import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:huawei_push/huawei_push.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../services/notification_service.dart';
import 'push_service.dart';

/// 后台透传消息回调（App 被杀/后台时由 HMS 唤起，必须是顶层函数）。
/// 走与前台一致的本地通知逻辑；正文预览开关从 SharedPreferences 读取。
@pragma('vm:entry-point')
void huaweiBackgroundMessageCallback(RemoteMessage message) async {
  try {
    final prefs = await SharedPreferences.getInstance();
    if (!(prefs.getBool('tmessage.notifyEnabled') ?? true)) return;
    final preview = prefs.getBool('tmessage.notifyPreview') ?? false;
    final payload = parsePushPayload(message);
    final service = NotificationService();
    await service.showMessage(
      peerId: payload.peerId ?? 0,
      nickname: payload.title,
      body: preview && payload.body != null ? payload.body! : '发来一条新消息',
    );
  } catch (e) {
    debugPrint('华为后台透传消息处理失败：$e');
  }
}

/// 服务端推送 payload 的容错解析。
/// 约定字段（服务端发送时请按此）：title/nickname、body/preview/content、
/// peerId/senderId。data 可能是 JSON 字符串或 dataOfMap。
class PushPayload {
  final String title;
  final String? body;
  final int? peerId;
  const PushPayload({required this.title, this.body, this.peerId});
}

PushPayload parsePushPayload(RemoteMessage message) {
  final map = <String, dynamic>{};
  if (message.dataOfMap != null) map.addAll(message.dataOfMap!);
  if (message.data != null && message.data!.isNotEmpty) {
    try {
      final decoded = jsonDecode(message.data!);
      if (decoded is Map) map.addAll(Map<String, dynamic>.from(decoded));
    } catch (_) {}
  }
  final notification = message.notification;
  final title =
      (map['title'] ?? map['nickname'] ?? notification?.title ?? 'TMessage')
          .toString();
  final body =
      (map['body'] ?? map['preview'] ?? map['content'] ?? notification?.body)
          ?.toString();
  final peerRaw = map['peerId'] ?? map['senderId'] ?? map['fromUserId'];
  final peerId = peerRaw is num
      ? peerRaw.toInt()
      : int.tryParse('${peerRaw ?? ''}');
  return PushPayload(title: title, body: body, peerId: peerId);
}

/// 华为 Push Kit 实现（仅安卓）。
///
/// - 包名 com.kai.tmessage，AGC 项目 TMessage（APP ID 120469593），
///   配置文件 android/app/agconnect-services.json（已 .gitignore）。
/// - token 通过 Push.getToken('HCM') 申请、getTokenStream 接收，
///   注册到服务端 POST /api/devices，platform 固定 "android"。
/// - 无 HMS Core / 非华为机 / 申请失败：obtainPushToken 返回 null，
///   上层降级为本地通知模式，不崩溃。
/// - Windows 等非安卓平台绝不调用本类（AppState 按平台选择实现）。
class HuaweiPushService extends PushService {
  String? _cachedToken;
  StreamSubscription<String>? _tokenSub;
  StreamSubscription<RemoteMessage>? _messageSub;
  StreamSubscription<dynamic>? _openedSub;
  bool _listenersReady = false;

  /// token 刷新回调（AppState 收到后重新上报服务端）。
  void Function(String token)? onTokenRefresh;

  /// 前台透传消息回调。
  void Function(PushPayload payload)? onDataMessage;

  /// 点击通知打开 App 回调（peerId 可能为 null）。
  void Function(int? peerId)? onNotificationOpened;

  @override
  String get platform => 'android';

  @override
  String get deviceName => 'Android 设备';

  bool get isSupported => Platform.isAndroid;

  void _ensureListeners() {
    if (_listenersReady || !isSupported) return;
    _listenersReady = true;
    _tokenSub = Push.getTokenStream.listen((token) {
      if (token.isEmpty) return;
      final changed = _cachedToken != token;
      _cachedToken = token;
      if (changed) onTokenRefresh?.call(token);
    }, onError: (Object e) => debugPrint('华为 Push token 流错误：$e'));
    _messageSub = Push.onMessageReceivedStream.listen(
      (message) => onDataMessage?.call(parsePushPayload(message)),
      onError: (Object e) => debugPrint('华为 Push 消息流错误：$e'),
    );
    _openedSub = Push.onNotificationOpenedApp.listen((event) {
      int? peerId;
      try {
        final map = event is Map ? event : const {};
        final extras = map['extras'];
        final data = extras is Map ? extras : map;
        final raw = data['peerId'] ?? data['senderId'];
        peerId = raw is num ? raw.toInt() : int.tryParse('${raw ?? ''}');
      } catch (_) {}
      onNotificationOpened?.call(peerId);
    }, onError: (Object e) => debugPrint('华为 Push 打开流错误：$e'));
  }

  /// 初始化：开启推送 + 注册后台透传处理器。失败静默降级。
  Future<void> init() async {
    if (!isSupported) return;
    _ensureListeners();
    try {
      await Push.turnOnPush();
    } catch (e) {
      debugPrint('华为 Push turnOnPush 失败（降级本地通知）：$e');
    }
    try {
      await Push.registerBackgroundMessageHandler(
        huaweiBackgroundMessageCallback,
      );
    } catch (e) {
      debugPrint('华为 Push 后台处理器注册失败：$e');
    }
  }

  @override
  Future<String?> obtainPushToken() async {
    if (!isSupported) return null;
    if (_cachedToken != null && _cachedToken!.isNotEmpty) {
      return _cachedToken;
    }
    _ensureListeners();
    try {
      final completer = Completer<String?>();
      late StreamSubscription<String> sub;
      sub = Push.getTokenStream.listen(
        (token) {
          if (token.isNotEmpty && !completer.isCompleted) {
            completer.complete(token);
          }
        },
        onError: (Object e) {
          if (!completer.isCompleted) completer.complete(null);
        },
      );
      Push.getToken(RemoteMessage.INSTANCE_ID_SCOPE);
      final token = await completer.future.timeout(
        const Duration(seconds: 12),
        onTimeout: () => null,
      );
      await sub.cancel();
      if (token != null && token.isNotEmpty) _cachedToken = token;
      return token;
    } catch (e) {
      debugPrint('华为 Push 获取 token 失败（降级本地通知）：$e');
      return null;
    }
  }

  void dispose() {
    _tokenSub?.cancel();
    _messageSub?.cancel();
    _openedSub?.cancel();
  }
}

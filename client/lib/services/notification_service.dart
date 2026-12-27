import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

/// 本地通知：安卓 / iOS / Windows / macOS / Linux 均由
/// flutter_local_notifications 统一提供（v23 起含 Windows 实现，
/// 无需再引入 local_notifier）。
///
/// 隐私默认：只显示「昵称 + 发来一条新消息」，正文预览需在设置里开启。
class NotificationService {
  final FlutterLocalNotificationsPlugin _plugin =
      FlutterLocalNotificationsPlugin();
  bool _ready = false;
  int _nextId = 1000;

  /// 点击单聊通知回调。payload 格式 `peer:<id>`（兼容旧版纯数字）。
  void Function(int peerId)? onTapPeer;

  /// 点击群聊通知回调。payload 格式 `group:<id>`。
  void Function(int groupId)? onTapGroup;

  Future<void> init() async {
    if (_ready) return;
    try {
      const settings = InitializationSettings(
        android: AndroidInitializationSettings('@mipmap/ic_launcher'),
        iOS: DarwinInitializationSettings(
          requestAlertPermission: false,
          requestBadgePermission: false,
          requestSoundPermission: false,
        ),
        macOS: DarwinInitializationSettings(
          requestAlertPermission: false,
          requestBadgePermission: false,
          requestSoundPermission: false,
        ),
        linux: LinuxInitializationSettings(defaultActionName: '打开 TMessage'),
        windows: WindowsInitializationSettings(
          appName: 'TMessage',
          appUserModelId: 'TMessage.Client',
          // 固定 GUID，标识通知激活回调；发布后不要更改
          guid: '8f3b2c4a-5d6e-4f70-9a1b-2c3d4e5f6a7b',
        ),
      );
      await _plugin.initialize(
        settings: settings,
        onDidReceiveNotificationResponse: (response) {
          final payload = response.payload ?? '';
          if (payload.startsWith('group:')) {
            final groupId = int.tryParse(payload.substring(6));
            if (groupId != null) onTapGroup?.call(groupId);
            return;
          }
          final peerId = int.tryParse(
            payload.startsWith('peer:') ? payload.substring(5) : payload,
          );
          if (peerId != null) onTapPeer?.call(peerId);
        },
      );
      _ready = true;
    } catch (e) {
      debugPrint('通知初始化失败（不影响聊天）：$e');
    }
  }

  /// 安卓 13+ / iOS 需要运行时授权，登录后调用一次。
  Future<void> requestPermission() async {
    try {
      if (Platform.isAndroid) {
        await _plugin
            .resolvePlatformSpecificImplementation<
              AndroidFlutterLocalNotificationsPlugin
            >()
            ?.requestNotificationsPermission();
      } else if (Platform.isIOS) {
        await _plugin
            .resolvePlatformSpecificImplementation<
              IOSFlutterLocalNotificationsPlugin
            >()
            ?.requestPermissions(alert: true, badge: true, sound: true);
      }
    } catch (_) {}
  }

  Future<void> showMessage({
    required int peerId,
    required String nickname,
    required String body,
  }) => _show(title: nickname, body: body, payload: 'peer:$peerId');

  /// 群消息通知：标题为群名，正文由调用方拼（含发送者 / 被@文案）。
  Future<void> showGroupMessage({
    required int groupId,
    required String groupName,
    required String body,
  }) => _show(title: groupName, body: body, payload: 'group:$groupId');

  Future<void> _show({
    required String title,
    required String body,
    required String payload,
  }) async {
    if (!_ready) await init();
    if (!_ready) return;
    try {
      await _plugin.show(
        id: _nextId++,
        title: title,
        body: body,
        notificationDetails: const NotificationDetails(
          android: AndroidNotificationDetails(
            'tmessage_messages',
            '新消息',
            channelDescription: 'TMessage 新消息提醒',
            importance: Importance.high,
            priority: Priority.high,
          ),
          iOS: DarwinNotificationDetails(),
          macOS: DarwinNotificationDetails(),
          linux: LinuxNotificationDetails(),
          windows: WindowsNotificationDetails(),
        ),
        payload: payload,
      );
    } catch (e) {
      debugPrint('通知展示失败：$e');
    }
  }
}

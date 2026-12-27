import 'dart:io';
import 'dart:math';

import 'package:shared_preferences/shared_preferences.dart';

import '../api/api_client.dart';

/// 设备推送注册抽象层。
///
/// 实现：
/// - 安卓：HuaweiPushService（华为 Push Kit，见 huawei_push_service.dart），
///   真实 token 注册到 POST /api/devices {platform:"android"}；
///   无 HMS/申请失败时降级为本地通知 + 本地 deviceId 占位注册。
/// - Windows 等非安卓：LocalOnlyPushService，本地 deviceId 占位注册，
///   提醒靠 SSE 长连接 + 本地通知（App 存活时有效）。
///
/// TODO(FCM)：如需覆盖非华为安卓机，再加 FirebaseMessaging 实现；
///   国内网络下 FCM 通道不可靠，仅作补充，暂未做。
abstract class PushService {
  /// 平台标识，注册到服务端 /api/devices 的 platform 字段。
  String get platform;

  /// 取得推送 token。本地占位实现返回持久化的 deviceId。
  Future<String?> obtainPushToken();

  /// 设备名（展示用），如「Android 设备」「Windows 电脑」。
  String get deviceName;

  /// 登录成功后调用：把 token 注册到服务端。失败静默（不阻塞登录）。
  Future<void> register(ApiClient api) async {
    try {
      final token = await obtainPushToken();
      if (token == null || token.isEmpty) return;
      await api.registerDevice(
        platform: platform,
        pushToken: token,
        deviceName: deviceName,
      );
    } catch (_) {
      // 设备注册失败不影响聊天功能，下次登录会重试
    }
  }
}

String _platformName() {
  if (Platform.isAndroid) return 'android';
  if (Platform.isIOS) return 'ios';
  if (Platform.isWindows) return 'windows';
  if (Platform.isMacOS) return 'macos';
  if (Platform.isLinux) return 'linux';
  return 'unknown';
}

String _deviceDisplayName() {
  final os = Platform.operatingSystemVersion;
  final short = os.length > 40 ? os.substring(0, 40) : os;
  return switch (_platformName()) {
    'android' => 'Android 设备',
    'ios' => 'iPhone/iPad',
    'windows' => 'Windows 电脑',
    'macos' => 'Mac',
    'linux' => 'Linux 电脑 ($short)',
    _ => short,
  };
}

/// 本地占位实现：deviceId 首次生成后持久化在 SharedPreferences。
class LocalOnlyPushService extends PushService {
  static const _kDeviceId = 'tmessage.deviceId';

  @override
  String get platform => _platformName();

  @override
  String get deviceName => _deviceDisplayName();

  @override
  Future<String?> obtainPushToken() async {
    final prefs = await SharedPreferences.getInstance();
    var id = prefs.getString(_kDeviceId);
    if (id == null || id.isEmpty) {
      id = _generateUuid();
      await prefs.setString(_kDeviceId, id);
    }
    return id;
  }

  String _generateUuid() {
    final rnd = Random.secure();
    final bytes = List<int>.generate(16, (_) => rnd.nextInt(256));
    bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
    bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant
    String hex(int start, int end) => bytes
        .sublist(start, end)
        .map((b) => b.toRadixString(16).padLeft(2, '0'))
        .join();
    return '${hex(0, 4)}-${hex(4, 6)}-${hex(6, 8)}-${hex(8, 10)}-${hex(10, 16)}';
  }
}

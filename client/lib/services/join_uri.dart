/// 扫码加入 URI 解析（纯函数，无平台依赖，可单元测试）。
///
/// 二维码内容格式：`tmessage://join?server=<host:port>&invite=<code>`
/// - server 必填：host:port / 域名 / 带 scheme 均可（URL 编码后也行）
/// - invite 可选：邀请码，缺失或为空视为无邀请码
/// 解析失败抛 [FormatException]，message 为可直接展示的中文提示。
library;

/// 解析结果：服务器地址（原样交给 normalizeServerUrl 归一化）+ 邀请码。
class JoinTarget {
  final String server;
  final String? inviteCode;
  const JoinTarget({required this.server, this.inviteCode});

  @override
  bool operator ==(Object other) =>
      other is JoinTarget &&
      other.server == server &&
      other.inviteCode == inviteCode;

  @override
  int get hashCode => Object.hash(server, inviteCode);

  @override
  String toString() => 'JoinTarget(server: $server, inviteCode: $inviteCode)';
}

/// 解析扫码得到的字符串。不是 TMessage 加入码时抛 [FormatException]。
JoinTarget parseJoinUri(String raw) {
  final s = raw.trim();
  if (s.isEmpty) {
    throw const FormatException('二维码内容为空，请重新扫描');
  }
  final uri = Uri.tryParse(s);
  if (uri == null || uri.scheme.toLowerCase() != 'tmessage') {
    throw const FormatException('这不是 TMessage 的加入二维码，请扫描服务器提供的二维码');
  }
  // host 段即动作名：tmessage://join?...；也容忍 tmessage:///join?...
  final action = uri.host.isNotEmpty
      ? uri.host.toLowerCase()
      : uri.path.replaceAll('/', '').toLowerCase();
  if (action != 'join') {
    throw const FormatException('这不是 TMessage 的加入二维码，请扫描服务器提供的二维码');
  }
  final params = uri.queryParameters;
  final server = (params['server'] ?? '').trim();
  if (server.isEmpty) {
    throw const FormatException('二维码里没有服务器地址，请让管理员重新生成二维码');
  }
  if (server.contains(' ') || server.contains('\t')) {
    throw const FormatException('二维码里的服务器地址格式不对，请让管理员重新生成二维码');
  }
  final invite = (params['invite'] ?? params['inviteCode'] ?? '').trim();
  return JoinTarget(
    server: server,
    inviteCode: invite.isEmpty ? null : invite,
  );
}

/// 不抛异常版：解析失败返回 null（扫码页区分「还没扫到」与「扫错了」时用）。
JoinTarget? tryParseJoinUri(String raw) {
  try {
    return parseJoinUri(raw);
  } on FormatException {
    return null;
  }
}

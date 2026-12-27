import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:http/http.dart' as http;

import '../models/models.dart';

/// 本客户端支持的 API 版本。服务端 apiVersion 大于此值视为不兼容。
const int kSupportedApiVersion = 1;

class ApiException implements Exception {
  final String message;
  final int? status;
  const ApiException(this.message, {this.status});

  bool get isUnauthorized => status == 401;

  @override
  String toString() => message;
}

/// 服务器地址容错处理：
/// - 自动补 http:// 前缀（用户已写 https:// 则保留）
/// - 去尾斜杠、去首尾空格
/// - 支持 IP:端口、域名、域名:端口、带路径前缀（反向代理子路径）
/// 非法输入抛 [ApiException]，message 为可直接展示的中文提示。
String normalizeServerUrl(String raw) {
  var s = raw.trim();
  if (s.isEmpty) throw const ApiException('请输入服务器地址');
  if (s.contains(' ') || s.contains('\t')) {
    throw const ApiException('服务器地址不能包含空格，请检查后重试');
  }
  if (!s.contains('://')) s = 'http://$s';
  while (s.endsWith('/')) {
    s = s.substring(0, s.length - 1);
  }
  final uri = Uri.tryParse(s);
  if (uri == null || uri.host.isEmpty) {
    throw const ApiException(
      '服务器地址格式不对，示例：192.168.1.10:3000 或 chat.example.com',
    );
  }
  if (uri.scheme != 'http' && uri.scheme != 'https') {
    throw const ApiException('只支持 http:// 或 https:// 开头的服务器地址');
  }
  if (uri.hasQuery || uri.hasFragment) {
    throw const ApiException('服务器地址不应包含 ? 或 # 后面的内容');
  }
  // 重组，去掉默认端口的显式写法不做处理，保持用户输入语义
  final path = uri.path.endsWith('/')
      ? uri.path.substring(0, uri.path.length - 1)
      : uri.path;
  return Uri(
    scheme: uri.scheme,
    userInfo: uri.userInfo.isEmpty ? null : uri.userInfo,
    host: uri.host,
    port: uri.hasPort ? uri.port : null,
    path: path.isEmpty ? null : path,
  ).toString().replaceAll(RegExp(r'/$'), '');
}

/// TMessage REST API 客户端。所有请求带 Authorization: Bearer `token`（如已登录）。
class ApiClient {
  String baseUrl;
  String? token;
  final http.Client _client;

  ApiClient(this.baseUrl, {this.token, http.Client? client})
    : _client = client ?? http.Client();

  Map<String, String> get authHeaders => {
    if (token != null && token!.isNotEmpty) 'Authorization': 'Bearer $token',
  };

  /// 相对媒体路径（/uploads/xxx）拼成完整 URL。加载时必须带 [authHeaders]。
  String mediaUrl(String? path) {
    if (path == null || path.isEmpty) return '';
    if (path.startsWith('http://') || path.startsWith('https://')) return path;
    return '$baseUrl${path.startsWith('/') ? '' : '/'}$path';
  }

  Uri _uri(String path, [Map<String, String>? query]) =>
      Uri.parse('$baseUrl$path').replace(queryParameters: query);

  Never _throwNetwork(Object e) {
    if (e is TimeoutException) {
      throw const ApiException('连接服务器超时，请确认服务器已启动、地址和端口正确');
    }
    if (e is SocketException) {
      throw const ApiException('连不上服务器，请确认地址正确、服务器已启动，且手机/电脑与服务器在同一网络');
    }
    if (e is HandshakeException) {
      throw const ApiException('HTTPS 证书校验失败，请检查服务器证书，或改用 http:// 地址');
    }
    if (e is http.ClientException) {
      throw const ApiException('网络请求失败，请检查网络连接后重试');
    }
    throw ApiException('请求失败：$e');
  }

  Future<Map<String, dynamic>> _request(
    String method,
    String path, {
    Map<String, dynamic>? body,
    Map<String, String>? query,
    bool auth = true,
    Duration timeout = const Duration(seconds: 15),
  }) async {
    http.Response res;
    try {
      final headers = <String, String>{
        'Accept': 'application/json',
        if (auth) ...authHeaders,
        if (body != null) 'Content-Type': 'application/json',
      };
      final uri = _uri(path, query);
      final encoded = body == null ? null : jsonEncode(body);
      res = await switch (method) {
        'GET' => _client.get(uri, headers: headers),
        'POST' => _client.post(uri, headers: headers, body: encoded),
        'PATCH' => _client.patch(uri, headers: headers, body: encoded),
        _ =>
          _client
              .send(
                http.Request(method, uri)
                  ..headers.addAll(headers)
                  ..body = encoded ?? '',
              )
              .then(http.Response.fromStream),
      }.timeout(timeout);
    } on ApiException {
      rethrow;
    } catch (e) {
      _throwNetwork(e);
    }
    Map<String, dynamic> data = {};
    if (res.body.isNotEmpty) {
      try {
        final decoded = jsonDecode(utf8.decode(res.bodyBytes));
        if (decoded is Map) data = Map<String, dynamic>.from(decoded);
      } catch (_) {
        // 非 JSON 响应：下面按状态码报错
      }
    }
    if (res.statusCode < 200 || res.statusCode >= 300) {
      final msg = (data['error'] ?? data['message'])?.toString();
      throw ApiException(
        msg ??
            switch (res.statusCode) {
              401 => '登录已失效，请重新登录',
              403 => '没有权限执行此操作',
              404 => '请求的资源不存在（404）',
              >= 500 => '服务器内部错误（${res.statusCode}），请稍后重试',
              _ => '请求失败（${res.statusCode}）',
            },
        status: res.statusCode,
      );
    }
    return data;
  }

  /// 验证服务器：GET /api/server-info，并校验是不是 TMessage、版本是否兼容。
  /// 失败抛中文 [ApiException]，区分连不上 / 超时 / 不是 TMessage / 版本不兼容。
  Future<ServerInfo> probeServerInfo() async {
    http.Response res;
    try {
      res = await _client
          .get(
            _uri('/api/server-info'),
            headers: {'Accept': 'application/json'},
          )
          .timeout(const Duration(seconds: 8));
    } catch (e) {
      _throwNetwork(e);
    }
    Map<String, dynamic>? data;
    try {
      final decoded = jsonDecode(utf8.decode(res.bodyBytes));
      if (decoded is Map) data = Map<String, dynamic>.from(decoded);
    } catch (_) {}
    if (res.statusCode != 200 || data == null || data['apiVersion'] == null) {
      throw const ApiException('这个地址能连上，但返回的不是 TMessage 服务器，请确认地址和端口没有填错');
    }
    final info = ServerInfo.fromJson(data);
    if (info.apiVersion > kSupportedApiVersion) {
      throw ApiException(
        '服务器版本太新（API v${info.apiVersion}），当前客户端只支持 API v$kSupportedApiVersion，请升级客户端',
      );
    }
    if (info.apiVersion < 1) {
      throw const ApiException('服务器 API 版本异常，不是兼容的 TMessage 服务器');
    }
    return info;
  }

  Future<(User, String)> register({
    required String username,
    required String nickname,
    required String password,
    String? inviteCode,
  }) async {
    final data = await _request(
      'POST',
      '/api/register',
      auth: false,
      body: {
        'username': username,
        'nickname': nickname,
        'password': password,
        if (inviteCode != null && inviteCode.isNotEmpty)
          'inviteCode': inviteCode,
      },
    );
    return (
      User.fromJson(Map<String, dynamic>.from(data['user'] as Map)),
      (data['token'] ?? '').toString(),
    );
  }

  Future<(User, String)> login(String username, String password) async {
    final data = await _request(
      'POST',
      '/api/login',
      auth: false,
      body: {'username': username, 'password': password},
    );
    return (
      User.fromJson(Map<String, dynamic>.from(data['user'] as Map)),
      (data['token'] ?? '').toString(),
    );
  }

  Future<void> logout() async {
    try {
      await _request('POST', '/api/logout', body: {});
    } catch (_) {
      // 本地退出不因服务端失败而阻塞
    }
  }

  Future<User> me() async {
    final data = await _request('GET', '/api/me');
    return User.fromJson(Map<String, dynamic>.from(data['user'] as Map));
  }

  Future<User> updateMe(Map<String, dynamic> patch) async {
    final data = await _request('PATCH', '/api/me', body: patch);
    return User.fromJson(Map<String, dynamic>.from(data['user'] as Map));
  }

  Future<List<UserSummary>> users() async {
    final data = await _request('GET', '/api/users');
    final list = (data['users'] as List?) ?? const [];
    return list
        .map((e) => UserSummary.fromJson(Map<String, dynamic>.from(e as Map)))
        .toList();
  }

  Future<(List<Message>, bool)> messages({
    required int peer,
    int limit = 40,
    int? before,
    int? myId,
  }) async {
    final data = await _request(
      'GET',
      '/api/messages',
      query: {
        'peer': '$peer',
        'limit': '$limit',
        if (before != null) 'before': '$before',
      },
    );
    final list = (data['messages'] as List?) ?? const [];
    final msgs =
        list
            .map(
              (e) => Message.fromJson(
                Map<String, dynamic>.from(e as Map),
                myId: myId,
              ),
            )
            .toList()
          ..sort((a, b) => a.id.compareTo(b.id));
    return (msgs, data['hasMore'] == true);
  }

  Future<Message> sendMessage({
    required int to,
    required String type,
    String? content,
    String? mediaUrl,
    String? mediaName,
    num? duration,
    int? quoteId,
    int? myId,
  }) async {
    final data = await _request(
      'POST',
      '/api/messages',
      body: {
        'to': to,
        'type': type,
        'content': ?content,
        'mediaUrl': ?mediaUrl,
        'mediaName': ?mediaName,
        'duration': ?duration,
        'quoteId': ?quoteId,
      },
    );
    return Message.fromJson(
      Map<String, dynamic>.from(data['message'] as Map),
      myId: myId,
    );
  }

  Future<void> recallMessage(int id) =>
      _request('POST', '/api/messages/$id/recall', body: {});

  Future<void> deleteMessage(int id) =>
      _request('POST', '/api/messages/$id/delete', body: {});

  Future<void> typing(int to) async {
    try {
      await _request(
        'POST',
        '/api/typing',
        body: {'to': to},
        timeout: const Duration(seconds: 5),
      );
    } catch (_) {
      // 打字状态失败不打扰用户
    }
  }

  /// 原始二进制上传：POST /api/upload，
  /// 头 Authorization、X-File-Name: encodeURIComponent(文件名)、Content-Type。
  Future<UploadResult> upload(
    List<int> bytes, {
    required String fileName,
    required String mime,
    void Function(double progress)? onProgress,
  }) async {
    final req = http.StreamedRequest('POST', _uri('/api/upload'));
    req.headers.addAll({
      ...authHeaders,
      'Content-Type': mime,
      'X-File-Name': Uri.encodeComponent(fileName),
    });
    req.contentLength = bytes.length;
    http.StreamedResponse streamed;
    try {
      final future = _client.send(req);
      const chunk = 64 * 1024;
      for (var i = 0; i < bytes.length; i += chunk) {
        final end = i + chunk > bytes.length ? bytes.length : i + chunk;
        req.sink.add(bytes.sublist(i, end));
        onProgress?.call(end / bytes.length);
      }
      await req.sink.close();
      streamed = await future.timeout(const Duration(minutes: 3));
    } catch (e) {
      if (e is ApiException) rethrow;
      _throwNetwork(e);
    }
    final res = await http.Response.fromStream(streamed);
    Map<String, dynamic> data = {};
    try {
      final decoded = jsonDecode(utf8.decode(res.bodyBytes));
      if (decoded is Map) data = Map<String, dynamic>.from(decoded);
    } catch (_) {}
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw ApiException(
        (data['error'] ?? '上传失败（${res.statusCode}）').toString(),
        status: res.statusCode,
      );
    }
    return UploadResult.fromJson(data);
  }

  // -------------------------------------------------------------- 群聊

  /// 响应容错：群对象可能在 data['group']，也可能就是 data 本身。
  Group _parseGroup(Map<String, dynamic> data) {
    final raw = data['group'];
    return Group.fromJson(
      raw is Map ? Map<String, dynamic>.from(raw) : data,
    );
  }

  Future<Group> createGroup({
    required String name,
    required List<int> memberIds,
  }) async {
    final data = await _request(
      'POST',
      '/api/groups',
      body: {'name': name, 'memberIds': memberIds},
    );
    return _parseGroup(data);
  }

  Future<List<Group>> groups() async {
    final data = await _request('GET', '/api/groups');
    final list = (data['groups'] ?? data['items'] ?? data['list']) as List?;
    return (list ?? const [])
        .whereType<Map>()
        .map((e) => Group.fromJson(Map<String, dynamic>.from(e)))
        .toList();
  }

  Future<Group> group(int groupId) async {
    final data = await _request('GET', '/api/groups/$groupId');
    return _parseGroup(data);
  }

  /// 改群名 / 群公告（只传要改的字段）。
  Future<Group> updateGroup(
    int groupId, {
    String? name,
    String? announcement,
  }) async {
    final data = await _request(
      'PATCH',
      '/api/groups/$groupId',
      body: {'name': ?name, 'announcement': ?announcement},
    );
    return _parseGroup(data);
  }

  Future<Group> addGroupMembers(int groupId, List<int> memberIds) async {
    final data = await _request(
      'POST',
      '/api/groups/$groupId/members',
      body: {'memberIds': memberIds},
    );
    return _parseGroup(data);
  }

  Future<void> removeGroupMember(int groupId, int userId) => _request(
    'DELETE',
    '/api/groups/$groupId/members/$userId',
  );

  Future<void> leaveGroup(int groupId) =>
      _request('POST', '/api/groups/$groupId/leave', body: {});

  Future<void> dissolveGroup(int groupId) =>
      _request('DELETE', '/api/groups/$groupId');

  Future<Group> transferGroup(int groupId, int userId) async {
    final data = await _request(
      'POST',
      '/api/groups/$groupId/transfer',
      body: {'userId': userId},
    );
    return _parseGroup(data);
  }

  Future<void> setGroupMuted(int groupId, bool muted) => _request(
    'POST',
    '/api/groups/$groupId/mute',
    body: {'muted': muted},
  );

  Future<(List<Message>, bool)> groupMessages({
    required int groupId,
    int limit = 40,
    int? before,
    int? myId,
  }) async {
    final data = await _request(
      'GET',
      '/api/groups/$groupId/messages',
      query: {'limit': '$limit', if (before != null) 'before': '$before'},
    );
    final list = (data['messages'] as List?) ?? const [];
    final msgs =
        list
            .whereType<Map>()
            .map(
              (e) => Message.fromJson(
                Map<String, dynamic>.from(e),
                myId: myId,
              ),
            )
            .toList()
          ..sort((a, b) => a.id.compareTo(b.id));
    return (msgs, data['hasMore'] == true);
  }

  Future<Message> sendGroupMessage({
    required int groupId,
    required String type,
    String? content,
    String? mediaUrl,
    String? mediaName,
    num? duration,
    int? quoteId,
    List<int> mentions = const [],
    int? myId,
  }) async {
    final data = await _request(
      'POST',
      '/api/groups/$groupId/messages',
      body: {
        'type': type,
        'content': ?content,
        'mediaUrl': ?mediaUrl,
        'mediaName': ?mediaName,
        'duration': ?duration,
        'quoteId': ?quoteId,
        if (mentions.isNotEmpty) 'mentions': mentions,
      },
    );
    final raw = data['message'];
    return Message.fromJson(
      raw is Map ? Map<String, dynamic>.from(raw) : data,
      myId: myId,
    );
  }

  // -------------------------------------------------------------- 已读 / 搜索

  /// 标记会话已读：单聊传 peerId，群聊传 groupId。失败静默（下次打开再报）。
  Future<void> markRead({int? peerId, int? groupId}) async {
    try {
      await _request(
        'POST',
        '/api/read',
        body: {'peerId': ?peerId, 'groupId': ?groupId},
        timeout: const Duration(seconds: 8),
      );
    } catch (_) {}
  }

  /// 全局搜索。type: all | message | user | group。
  /// 响应容错：{results:[...]} 或 {messages:[], users:[], groups:[]}。
  Future<List<SearchResultItem>> searchAll({
    required String query,
    String type = 'all',
  }) async {
    final data = await _request(
      'GET',
      '/api/search/all',
      query: {'q': query, 'type': type},
    );
    final results = <SearchResultItem>[];
    final flat = data['results'] ?? data['items'] ?? data['list'];
    if (flat is List) {
      for (final e in flat.whereType<Map>()) {
        results.add(
          SearchResultItem.fromJson(Map<String, dynamic>.from(e)),
        );
      }
      return results;
    }
    void addAll(String key, String kind) {
      final list = data[key];
      if (list is List) {
        for (final e in list.whereType<Map>()) {
          results.add(
            SearchResultItem.fromJson(
              Map<String, dynamic>.from(e),
              fallbackKind: kind,
            ),
          );
        }
      }
    }

    addAll('messages', 'message');
    addAll('users', 'user');
    addAll('contacts', 'user');
    addAll('groups', 'group');
    return results;
  }

  Future<void> registerDevice({
    required String platform,
    required String pushToken,
    required String deviceName,
  }) async {
    await _request(
      'POST',
      '/api/devices',
      body: {
        'platform': platform,
        'pushToken': pushToken,
        'deviceName': deviceName,
      },
    );
  }

  void close() => _client.close();
}

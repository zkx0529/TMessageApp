import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../api/api_client.dart';
import '../models/models.dart';
import '../push/huawei_push_service.dart';
import '../push/push_service.dart';
import 'notification_service.dart';
import 'sse_service.dart';

enum PushStatus { unknown, huaweiReady, huaweiUnavailable, localOnly }

/// 地址簿里的一台服务器（服务端可分发自建，客户端可保存多台并切换）。
class ServerEntry {
  final String name;
  final String baseUrl;
  const ServerEntry({required this.name, required this.baseUrl});

  Map<String, dynamic> toJson() => {'name': name, 'baseUrl': baseUrl};

  factory ServerEntry.fromJson(Map<String, dynamic> j) => ServerEntry(
    name: (j['name'] ?? '').toString(),
    baseUrl: (j['baseUrl'] ?? '').toString(),
  );
}

enum AppPhase {
  loading, // 启动恢复中
  serverSetup, // 首次打开 / 已清除服务器：输入服务器地址
  auth, // 已连服务器，未登录
  offline, // 有服务器+token，但启动时连不上，可重试
  main, // 已登录
}

/// 全局状态（ChangeNotifier，原生状态管理，不引重框架）。
class AppState extends ChangeNotifier {
  static const _kServer = 'tmessage.serverBase';
  static const _kServers = 'tmessage.servers';
  static const _kTokenLegacy = 'tmessage.token';
  static const _kNotifyEnabled = 'tmessage.notifyEnabled';
  static const _kNotifyPreview = 'tmessage.notifyPreview';

  final _secure = const FlutterSecureStorage();
  final NotificationService notifications = NotificationService();

  /// 安卓走华为 Push Kit，其余平台本地占位（Windows 不触碰华为代码）。
  final HuaweiPushService? huaweiPush = Platform.isAndroid
      ? HuaweiPushService()
      : null;
  late final PushService pushService = huaweiPush ?? LocalOnlyPushService();
  final LocalOnlyPushService _localPush = LocalOnlyPushService();

  /// 推送状态（设置页展示）。
  PushStatus pushStatus = PushStatus.unknown;

  String get pushStatusText => switch (pushStatus) {
    PushStatus.huaweiReady => '华为推送已接通（App 被杀也能收到提醒）',
    PushStatus.huaweiUnavailable => '华为推送不可用（无 HMS Core 或申请失败），已降级为本地通知',
    PushStatus.localOnly => '本地通知模式（长连接即时提醒）',
    PushStatus.unknown => '尚未注册（登录后自动注册）',
  };

  AppPhase phase = AppPhase.loading;
  String? startupError;
  String? serverBase;

  /// 已保存的服务器地址簿（名称 + 地址），当前服务器由 [serverBase] 标识。
  List<ServerEntry> servers = [];
  ServerInfo? serverInfo;
  ApiClient? api;
  User? me;
  List<UserSummary> users = [];
  List<Group> groups = [];
  bool sseConnected = true;

  /// 扫码加入暂存的邀请码：连接服务器后带进注册页预填，注册成功后清除。
  String? pendingInviteCode;

  bool notifyEnabled = true;
  bool notifyPreview = false; // 显示正文预览，默认关

  /// 当前正在看的会话 peerId（窄屏聊天页 / 宽屏右栏），用于抑制通知与未读。
  int? currentPeerId;

  /// 当前正在看的群 groupId，作用同 [currentPeerId]。
  int? currentGroupId;

  /// 正在输入的 peerId -> 收到 typing 事件的时间。
  final Map<int, DateTime> _typingAt = {};
  Timer? _typingTimer;

  SseService? _sse;
  final _eventController = StreamController<SseEvent>.broadcast();

  /// SSE 事件广播，聊天页订阅后增量更新。
  Stream<SseEvent> get events => _eventController.stream;

  /// SSE 重连成功广播，聊天页订阅后拉增量。
  final _reconnectController = StreamController<void>.broadcast();
  Stream<void> get reconnects => _reconnectController.stream;

  /// 总未读（免打扰群不计入角标，与微信一致）。
  int get totalUnread =>
      users.fold(0, (s, u) => s + u.unread) +
      groups.where((g) => !g.muted).fold(0, (s, g) => s + g.unread);

  List<UserSummary> get conversations {
    final list = users.where((u) => u.lastMessage != null).toList()
      ..sort((a, b) {
        final ta = a.lastMessage?.createdAt;
        final tb = b.lastMessage?.createdAt;
        if (ta == null && tb == null) return 0;
        if (ta == null) return 1;
        if (tb == null) return -1;
        return tb.compareTo(ta);
      });
    return list;
  }

  List<UserSummary> get contacts {
    final list = [...users]
      ..sort((a, b) {
        if (a.user.online != b.user.online) return a.user.online ? -1 : 1;
        return a.user.displayName.compareTo(b.user.displayName);
      });
    return list;
  }

  Group? groupOf(int groupId) {
    for (final g in groups) {
      if (g.id == groupId) return g;
    }
    return null;
  }

  /// 合并后的会话列表：单聊（有记录）+ 全部群聊，按最后消息时间倒序；
  /// 没消息的群按创建时间排在后面（建群后立刻能看到）。
  List<ConversationItem> get conversationItems {
    final items = <ConversationItem>[
      for (final u in conversations) ConversationItem.user(u),
      for (final g in groups) ConversationItem.group(g),
    ]..sort((a, b) {
        final ta = a.sortTime;
        final tb = b.sortTime;
        if (ta == null && tb == null) return 0;
        if (ta == null) return 1;
        if (tb == null) return -1;
        return tb.compareTo(ta);
      });
    return items;
  }

  UserSummary? summaryOf(int peerId) {
    for (final u in users) {
      if (u.user.id == peerId) return u;
    }
    return null;
  }

  bool isTyping(int peerId) {
    final t = _typingAt[peerId];
    return t != null && DateTime.now().difference(t).inSeconds < 4;
  }

  Map<String, String> get mediaHeaders => api?.authHeaders ?? const {};
  String mediaUrl(String? path) => api?.mediaUrl(path) ?? '';

  // ---------------------------------------------------------------- 启动

  Future<void> bootstrap() async {
    phase = AppPhase.loading;
    startupError = null;
    notifyListeners();
    final prefs = await SharedPreferences.getInstance();
    notifyEnabled = prefs.getBool(_kNotifyEnabled) ?? true;
    notifyPreview = prefs.getBool(_kNotifyPreview) ?? false;
    serverBase = prefs.getString(_kServer);
    servers = _decodeServers(prefs.getString(_kServers));
    if (serverBase != null &&
        serverBase!.isNotEmpty &&
        !servers.any((e) => e.baseUrl == serverBase)) {
      servers.add(ServerEntry(name: 'TMessage 服务器', baseUrl: serverBase!));
      await _persistServers(prefs);
    }
    if (serverBase == null || serverBase!.isEmpty) {
      phase = AppPhase.serverSetup;
      notifyListeners();
      return;
    }
    api = ApiClient(serverBase!);
    // 刷新服务器信息（注册开关等），失败不阻塞已有 token 的恢复
    try {
      serverInfo = await api!.probeServerInfo();
    } catch (_) {}
    final token = await _readToken(serverBase!);
    if (token == null || token.isEmpty) {
      phase = AppPhase.auth;
      notifyListeners();
      return;
    }
    api!.token = token;
    try {
      me = await api!.me();
      await _enterMain();
    } on ApiException catch (e) {
      if (e.isUnauthorized) {
        await _clearToken();
        phase = AppPhase.auth;
        startupError = '登录已失效，请重新登录';
      } else {
        phase = AppPhase.offline;
        startupError = e.message;
      }
      notifyListeners();
    }
  }

  Future<void> _enterMain() async {
    phase = AppPhase.main;
    startupError = null;
    notifyListeners();
    await notifications.init();
    unawaited(notifications.requestPermission());
    _startSse();
    await Future.wait([refreshUsers(), refreshGroups()]);
    unawaited(_registerDevice());
  }

  /// 设备注册：安卓优先华为 Push token，失败降级本地 deviceId；
  /// 非安卓直接本地 deviceId。token 刷新时自动重新上报。
  Future<void> _registerDevice() async {
    final client = api;
    if (client == null) return;
    final huawei = huaweiPush;
    if (huawei == null) {
      pushStatus = PushStatus.localOnly;
      notifyListeners();
      await _localPush.register(client);
      return;
    }
    huawei.onTokenRefresh = (token) {
      pushStatus = PushStatus.huaweiReady;
      notifyListeners();
      final c = api;
      if (c != null && me != null) {
        unawaited(
          c
              .registerDevice(
                platform: 'android',
                pushToken: token,
                deviceName: huawei.deviceName,
              )
              .catchError((_) {}),
        );
      }
    };
    huawei.onDataMessage = (payload) {
      // SSE 在线时前台消息已由长连接提醒，透传消息不再重复弹
      if (sseConnected || !notifyEnabled) return;
      if (payload.peerId != null && payload.peerId == currentPeerId) return;
      unawaited(
        notifications.showMessage(
          peerId: payload.peerId ?? 0,
          nickname: payload.title,
          body: notifyPreview && payload.body != null
              ? payload.body!
              : '发来一条新消息',
        ),
      );
    };
    huawei.onNotificationOpened = (peerId) {
      if (peerId != null) notifications.onTapPeer?.call(peerId);
    };
    await huawei.init();
    final token = await huawei.obtainPushToken();
    if (token != null && token.isNotEmpty) {
      pushStatus = PushStatus.huaweiReady;
      notifyListeners();
      try {
        await client.registerDevice(
          platform: 'android',
          pushToken: token,
          deviceName: huawei.deviceName,
        );
      } catch (_) {}
    } else {
      pushStatus = PushStatus.huaweiUnavailable;
      notifyListeners();
      await _localPush.register(client);
    }
  }

  // ---------------------------------------------------------------- 服务器

  /// token 按服务器隔离存储：secure storage key 带服务器地址标识，
  /// 切换服务器不串账号。旧版单 key 自动迁移。
  static String tokenKeyFor(String baseUrl) {
    // FNV-1a 64 位，稳定且不暴露地址本身
    var hash = 0xcbf29ce484222325;
    for (final byte in utf8.encode(baseUrl)) {
      hash ^= byte;
      hash = (hash * 0x100000001b3) & 0xFFFFFFFFFFFFFFFF;
    }
    return 'tmessage.token.${hash.toRadixString(16).padLeft(16, '0')}';
  }

  Future<String?> _readToken(String baseUrl) async {
    try {
      var token = await _secure.read(key: tokenKeyFor(baseUrl));
      if (token == null || token.isEmpty) {
        // 旧版单服务器 key 迁移到当前服务器名下
        token = await _secure.read(key: _kTokenLegacy);
        if (token != null && token.isNotEmpty) {
          await _secure.write(key: tokenKeyFor(baseUrl), value: token);
          await _secure.delete(key: _kTokenLegacy);
        }
      }
      return token;
    } catch (_) {
      return null;
    }
  }

  List<ServerEntry> _decodeServers(String? raw) {
    if (raw == null || raw.isEmpty) return [];
    try {
      final list = jsonDecode(raw) as List;
      return list
          .map((e) => ServerEntry.fromJson(Map<String, dynamic>.from(e as Map)))
          .where((e) => e.baseUrl.isNotEmpty)
          .toList();
    } catch (_) {
      return [];
    }
  }

  Future<void> _persistServers([SharedPreferences? prefs]) async {
    final p = prefs ?? await SharedPreferences.getInstance();
    await p.setString(
      _kServers,
      jsonEncode(servers.map((e) => e.toJson()).toList()),
    );
  }

  /// 验证服务器并设为当前（加入地址簿）。
  /// 该服务器此前登录过且 token 仍有效时直达主界面，否则去登录页。
  /// 其他服务器的 token 不受影响（按地址隔离）。
  Future<ServerInfo> connectServer(String rawInput, {String? name}) async {
    final base = normalizeServerUrl(rawInput);
    final probe = ApiClient(base);
    final info = await probe.probeServerInfo();
    final prefs = await SharedPreferences.getInstance();
    final entryName = (name != null && name.trim().isNotEmpty)
        ? name.trim()
        : info.serverName;
    final idx = servers.indexWhere((e) => e.baseUrl == base);
    if (idx >= 0) {
      servers[idx] = ServerEntry(name: entryName, baseUrl: base);
    } else {
      servers.add(ServerEntry(name: entryName, baseUrl: base));
    }
    await _persistServers(prefs);
    await prefs.setString(_kServer, base);
    _stopSse();
    serverBase = base;
    serverInfo = info;
    api = probe;
    me = null;
    users = [];
    groups = [];
    currentPeerId = null;
    currentGroupId = null;
    startupError = null;
    final token = await _readToken(base);
    if (token != null && token.isNotEmpty) {
      api!.token = token;
      try {
        me = await api!.me();
        await _enterMain();
        return info;
      } on ApiException catch (e) {
        if (e.isUnauthorized) {
          await _clearToken();
          startupError = '该服务器登录已失效，请重新登录';
        }
        // 网络类错误也落到登录页，用户可重试或换服务器
      }
    }
    phase = AppPhase.auth;
    notifyListeners();
    return info;
  }

  /// 从地址簿切换到某台已保存服务器。
  Future<ServerInfo> switchToServer(ServerEntry entry) =>
      connectServer(entry.baseUrl, name: entry.name);

  /// 从地址簿删除一台服务器（同时删它名下的 token）。
  /// 删的是当前服务器时退出到地址簿/地址页。
  Future<void> removeServer(String baseUrl) async {
    servers.removeWhere((e) => e.baseUrl == baseUrl);
    await _persistServers();
    try {
      await _secure.delete(key: tokenKeyFor(baseUrl));
    } catch (_) {}
    if (serverBase == baseUrl) {
      _stopSse();
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove(_kServer);
      serverBase = null;
      serverInfo = null;
      api = null;
      me = null;
      users = [];
      groups = [];
      currentPeerId = null;
      currentGroupId = null;
      phase = AppPhase.serverSetup;
    }
    notifyListeners();
  }

  /// 清除当前服务器（地址簿移除 + 清它名下的 token），回地址页。
  Future<void> clearServer() async {
    final base = serverBase;
    if (base == null) {
      phase = AppPhase.serverSetup;
      notifyListeners();
      return;
    }
    await removeServer(base);
  }

  Future<void> _clearToken() async {
    final base = serverBase;
    try {
      if (base != null) await _secure.delete(key: tokenKeyFor(base));
      await _secure.delete(key: _kTokenLegacy);
    } catch (_) {}
    api?.token = null;
  }

  // ---------------------------------------------------------------- 登录

  Future<void> login(String username, String password) async {
    final (user, token) = await api!.login(username, password);
    await _saveSession(user, token);
  }

  Future<void> register({
    required String username,
    required String nickname,
    required String password,
    String? inviteCode,
  }) async {
    final (user, token) = await api!.register(
      username: username,
      nickname: nickname,
      password: password,
      inviteCode: inviteCode,
    );
    pendingInviteCode = null;
    await _saveSession(user, token);
  }

  Future<void> _saveSession(User user, String token) async {
    me = user;
    api!.token = token;
    try {
      await _secure.write(key: tokenKeyFor(serverBase!), value: token);
    } catch (_) {
      // 安全存储不可用时本会话仍可使用，下次打开需重新登录
    }
    await _enterMain();
  }

  Future<void> logout() async {
    _stopSse();
    await api?.logout();
    await _clearToken();
    me = null;
    users = [];
    groups = [];
    currentPeerId = null;
    currentGroupId = null;
    phase = AppPhase.auth;
    notifyListeners();
  }

  Future<void> updateProfile(Map<String, dynamic> patch) async {
    me = await api!.updateMe(patch);
    notifyListeners();
  }

  // ---------------------------------------------------------------- 设置

  Future<void> setNotifyEnabled(bool v) async {
    notifyEnabled = v;
    notifyListeners();
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_kNotifyEnabled, v);
    if (v) unawaited(notifications.requestPermission());
  }

  Future<void> setNotifyPreview(bool v) async {
    notifyPreview = v;
    notifyListeners();
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_kNotifyPreview, v);
  }

  // ---------------------------------------------------------------- 用户列表

  Future<void> refreshUsers() async {
    if (api == null || me == null) return;
    try {
      users = await api!.users();
      users.removeWhere((u) => u.user.id == me!.id);
      notifyListeners();
    } on ApiException catch (e) {
      if (e.isUnauthorized) {
        await logout();
        startupError = '登录已失效，请重新登录';
        notifyListeners();
      }
      // 其他网络错误静默，SSE 重连后会再刷
    } catch (_) {}
  }

  /// 拉群列表。旧服务端没有群接口（404）时静默为空，不影响单聊。
  Future<void> refreshGroups() async {
    if (api == null || me == null) return;
    try {
      final fresh = await api!.groups();
      // 保留已加载的成员详情（列表接口不带 members）
      for (final g in fresh) {
        final old = groupOf(g.id);
        if (old != null && old.members.isNotEmpty && g.members.isEmpty) {
          g.members = old.members;
          if (g.memberCount <= 0) g.memberCount = old.memberCount;
        }
        if (g.id == currentGroupId) g.unread = 0;
      }
      groups = fresh;
      notifyListeners();
    } on ApiException catch (e) {
      if (e.isUnauthorized) {
        await logout();
        startupError = '登录已失效，请重新登录';
        notifyListeners();
      }
    } catch (_) {}
  }

  Future<void> refreshAll() =>
      Future.wait([refreshUsers(), refreshGroups()]);

  /// 打开单聊时调：本地清未读 + 上报服务端已读（对方收到 read 事件）。
  void markRead(int peerId) {
    final s = summaryOf(peerId);
    if (s != null && s.unread != 0) {
      s.unread = 0;
      notifyListeners();
    }
    final client = api;
    if (client != null) unawaited(client.markRead(peerId: peerId));
  }

  /// 打开群聊时调：本地清未读 + 上报服务端已读。
  void markGroupRead(int groupId) {
    final g = groupOf(groupId);
    if (g != null && g.unread != 0) {
      g.unread = 0;
      notifyListeners();
    }
    final client = api;
    if (client != null) unawaited(client.markRead(groupId: groupId));
  }

  /// 群详情/设置变更后回写本地群对象并刷新列表。
  void upsertGroup(Group group) {
    final old = groupOf(group.id);
    if (old == null) {
      groups = [group, ...groups];
    } else {
      // 详情/事件里的 group 可能不带 unread/muted，没带就不覆盖本地值，
      // 免得改名等 group:update 事件把未读清掉。
      old.mergeDetail(group);
      if (group.hasUnreadField) old.unread = group.unread;
      if (group.hasMutedField) old.muted = group.muted;
    }
    notifyListeners();
  }

  void removeGroupLocal(int groupId) {
    groups.removeWhere((g) => g.id == groupId);
    if (currentGroupId == groupId) currentGroupId = null;
    notifyListeners();
  }

  /// 本地发送成功后更新会话列表预览（单聊 + 群聊）。
  void onLocalMessageSent(Message m) {
    if (m.isGroup) {
      final g = groupOf(m.groupId!);
      if (g != null) {
        g.lastMessage = LastMessage.fromMessage(m);
        notifyListeners();
      } else {
        unawaited(refreshGroups());
      }
      return;
    }
    final peerId = m.mine ? m.receiverId : m.senderId;
    final s = summaryOf(peerId);
    if (s != null) {
      s.lastMessage = LastMessage.fromMessage(m);
      notifyListeners();
    } else {
      unawaited(refreshUsers());
    }
  }

  // ---------------------------------------------------------------- SSE

  void _startSse() {
    _stopSse();
    final base = serverBase;
    final token = api?.token;
    if (base == null || token == null) return;
    _sse = SseService(
      baseUrl: base,
      token: token,
      onEvent: _handleEvent,
      onReconnected: () {
        unawaited(refreshAll());
        _reconnectController.add(null);
      },
      onConnectionChanged: (connected) {
        if (sseConnected != connected) {
          sseConnected = connected;
          notifyListeners();
        }
      },
    )..start();
  }

  void _stopSse() {
    _sse?.stop();
    _sse = null;
  }

  void _handleEvent(SseEvent event) {
    _eventController.add(event);
    // 公告事件：event 名为 announcement，或 data 里带 type:'announcement'
    // （两种下发方式都认）。更新 serverInfo 后主界面横幅/登录页公告自动刷新；
    // 即时 SnackBar 由主界面订阅 events 流弹出（这里没有 BuildContext）。
    if (event.type == 'announcement' ||
        event.data['type'] == 'announcement') {
      _onAnnouncement(event.data);
      return;
    }
    switch (event.type) {
      case 'message':
        final raw = event.data['message'];
        if (raw is Map) {
          final m = Message.fromJson(
            Map<String, dynamic>.from(raw),
            myId: me?.id,
          );
          _onIncomingMessage(m);
        }
      case 'typing':
        final uid = (event.data['userId'] as num?)?.toInt();
        if (uid != null) {
          _typingAt[uid] = DateTime.now();
          notifyListeners();
          _typingTimer?.cancel();
          _typingTimer = Timer(const Duration(seconds: 4), notifyListeners);
        }
      case 'presence':
        final uid = (event.data['userId'] as num?)?.toInt();
        final s = uid == null ? null : summaryOf(uid);
        if (s != null) {
          s.user = s.user.copyWith(
            online: event.data['online'] == true,
            lastSeen: event.data['lastSeen'] == null
                ? null
                : DateTime.tryParse('${event.data['lastSeen']}')?.toLocal(),
          );
          notifyListeners();
        }
      case 'user:new':
      case 'user:update':
        final raw = event.data['user'];
        if (raw is Map) {
          final user = User.fromJson(Map<String, dynamic>.from(raw));
          if (user.id == me?.id) {
            me = user;
          } else {
            final s = summaryOf(user.id);
            if (s != null) {
              s.user = user;
            } else {
              users.add(UserSummary(user: user));
            }
          }
          notifyListeners();
        }
      case 'recall':
      case 'delete':
        // 会话预览可能受影响，轻量刷新列表（聊天页靠 events 流增量更新）
        unawaited(refreshAll());
      case 'group-message':
        final raw = event.data['message'];
        if (raw is Map) {
          final m = Message.fromJson(
            Map<String, dynamic>.from(raw),
            myId: me?.id,
          );
          // 容错：groupId 可能只在事件顶层
          final gid = m.groupId ??
              (event.data['groupId'] as num?)?.toInt();
          if (gid != null) _onIncomingGroupMessage(m, gid);
        }
      case 'group:added':
      case 'group:update':
        final raw = event.data['group'];
        if (raw is Map) {
          upsertGroup(Group.fromJson(Map<String, dynamic>.from(raw)));
        } else {
          unawaited(refreshGroups());
        }
      case 'group:removed':
        final gid = (event.data['groupId'] as num?)?.toInt() ??
            ((event.data['group'] as Map?)?['id'] as num?)?.toInt();
        if (gid != null) {
          removeGroupLocal(gid);
        } else {
          unawaited(refreshGroups());
        }
      case 'group-announcement':
        final gid = (event.data['groupId'] as num?)?.toInt();
        final text =
            (event.data['announcement'] ?? event.data['text'] ?? '')
                .toString()
                .trim();
        final g = gid == null ? null : groupOf(gid);
        if (g != null) {
          g.announcement = text;
          notifyListeners();
        } else {
          unawaited(refreshGroups());
        }
      case 'read':
        // 已读回执的细粒度更新由聊天页订阅 events 处理；
        // 这里只在对方读了我发的消息时不需要动未读数。
        break;
    }
  }

  void _onIncomingGroupMessage(Message m, int groupId) {
    if (me == null) return;
    final g = groupOf(groupId);
    if (g == null) {
      unawaited(refreshGroups());
    } else {
      g.lastMessage = LastMessage.fromMessage(m);
      if (!m.mine && currentGroupId != groupId) {
        g.unread += 1;
      }
      notifyListeners();
    }
    // 本地通知：自己发的、正在看的群、免打扰群不弹；被 @ 单独文案
    if (m.mine || currentGroupId == groupId || !notifyEnabled) return;
    if (g?.muted ?? false) return;
    final mentioned = me != null && m.mentions.contains(me!.id);
    final sender = m.senderNickname?.isNotEmpty == true
        ? m.senderNickname!
        : (g?.memberOf(m.senderId)?.displayName ?? '群成员');
    final body = mentioned
        ? '$sender 在群里@了你${notifyPreview ? '：${m.previewText}' : ''}'
        : (notifyPreview
              ? '$sender：${m.previewText}'
              : '$sender 发来一条新消息');
    unawaited(
      notifications.showGroupMessage(
        groupId: groupId,
        groupName: g?.name ?? '群聊',
        body: body,
      ),
    );
  }

  /// 公告更新：text 为空表示公告被清除。若事件顺带带了
  /// serverName / themeColor（品牌配置变更），一并更新，主题随之变。
  void _onAnnouncement(Map<String, dynamic> data) {
    final info = serverInfo;
    if (info == null) return;
    final text = (data['text'] ?? data['announcement'] ?? '')
        .toString()
        .trim();
    final name = (data['serverName'] ?? '').toString().trim();
    final color = (data['themeColor'] ?? '').toString().trim();
    serverInfo = info.copyWith(
      announcement: text,
      serverName: name.isEmpty ? null : name,
      themeColor: RegExp(r'^#[0-9a-fA-F]{6}$').hasMatch(color)
          ? color.toUpperCase()
          : null,
    );
    notifyListeners();
  }

  void _onIncomingMessage(Message m) {
    if (me == null) return;
    final peerId = m.mine ? m.receiverId : m.senderId;
    final s = summaryOf(peerId);
    if (s == null) {
      unawaited(refreshUsers());
    } else {
      s.lastMessage = LastMessage.fromMessage(m);
      if (!m.mine && currentPeerId != peerId) {
        s.unread += 1;
      }
      notifyListeners();
    }
    // 本地通知：自己发的、正在看的会话不弹
    if (!m.mine && currentPeerId != peerId && notifyEnabled) {
      final nickname = s?.user.displayName ?? '新消息';
      unawaited(
        notifications.showMessage(
          peerId: peerId,
          nickname: nickname,
          body: notifyPreview ? m.previewText : '发来一条新消息',
        ),
      );
    }
  }

  @override
  void dispose() {
    _stopSse();
    _typingTimer?.cancel();
    _eventController.close();
    _reconnectController.close();
    super.dispose();
  }
}


/// 会话列表合并项：单聊或群聊二选一。
class ConversationItem {
  final UserSummary? userSummary;
  final Group? group;
  const ConversationItem.user(this.userSummary) : group = null;
  const ConversationItem.group(this.group) : userSummary = null;

  bool get isGroup => group != null;
  int get unread => group?.unread ?? userSummary?.unread ?? 0;
  bool get muted => group?.muted ?? false;
  LastMessage? get lastMessage =>
      group?.lastMessage ?? userSummary?.lastMessage;
  DateTime? get sortTime =>
      lastMessage?.createdAt ?? group?.createdAt;
  String get title =>
      group?.name ?? userSummary?.user.displayName ?? '';
}

/// TMessage 数据模型，与服务端 API 契约一一对应。
library;

int _asInt(dynamic v) {
  if (v is int) return v;
  if (v is num) return v.toInt();
  return int.tryParse('${v ?? ''}') ?? 0;
}

DateTime? _asDate(dynamic v) {
  if (v == null) return null;
  if (v is num) {
    // 兼容秒 / 毫秒时间戳
    final ms = v > 100000000000 ? v.toInt() : (v * 1000).toInt();
    return DateTime.fromMillisecondsSinceEpoch(ms);
  }
  return DateTime.tryParse('$v')?.toLocal();
}

/// 旧服务端没有品牌化字段时的默认值。
const kDefaultServerName = 'TMessage';
const kDefaultThemeColor = '#07C160';

final _themeColorRe = RegExp(r'^#[0-9a-fA-F]{6}$');

/// 非空字符串才采用，否则用 [fallback]（容错旧服务端 / 空配置）。
String _asNonEmpty(dynamic v, String fallback) {
  final s = (v ?? '').toString().trim();
  return s.isEmpty ? fallback : s;
}

class ServerInfo {
  final String name;
  final String version;
  final int apiVersion;
  final bool registrationOpen;
  final bool inviteRequired;

  /// 管理面板可配置的品牌化字段（旧服务端无此字段时用默认值）。
  final String serverName; // 显示名，默认 TMessage
  final String themeColor; // #RRGGBB，默认 #07C160
  final String announcement; // 公告，空串表示无公告

  const ServerInfo({
    required this.name,
    required this.version,
    required this.apiVersion,
    required this.registrationOpen,
    required this.inviteRequired,
    this.serverName = kDefaultServerName,
    this.themeColor = kDefaultThemeColor,
    this.announcement = '',
  });

  factory ServerInfo.fromJson(Map<String, dynamic> j) {
    final rawColor = (j['themeColor'] ?? '').toString().trim();
    return ServerInfo(
      name: _asNonEmpty(j['name'], kDefaultServerName),
      version: (j['version'] ?? '').toString(),
      apiVersion: _asInt(j['apiVersion']),
      registrationOpen: j['registrationOpen'] != false,
      inviteRequired: j['inviteRequired'] == true,
      // serverName 缺失时退回 name（旧服务端只有 name）
      serverName: _asNonEmpty(
        j['serverName'],
        _asNonEmpty(j['name'], kDefaultServerName),
      ),
      themeColor: _themeColorRe.hasMatch(rawColor)
          ? rawColor.toUpperCase()
          : kDefaultThemeColor,
      announcement: (j['announcement'] ?? '').toString().trim(),
    );
  }

  bool get hasAnnouncement => announcement.isNotEmpty;

  ServerInfo copyWith({
    String? serverName,
    String? themeColor,
    String? announcement,
  }) => ServerInfo(
    name: name,
    version: version,
    apiVersion: apiVersion,
    registrationOpen: registrationOpen,
    inviteRequired: inviteRequired,
    serverName: serverName ?? this.serverName,
    themeColor: themeColor ?? this.themeColor,
    announcement: announcement ?? this.announcement,
  );
}

class User {
  final int id;
  final String username;
  final String nickname;
  final String? avatar; // /uploads/xxx 相对路径或 null
  final String signature;
  final DateTime? createdAt;
  final DateTime? lastSeen;
  final bool online;

  /// 管理面板字段（旧服务端无此字段时默认 user / active）。
  final String role; // user | admin
  final String status; // active | banned | disabled …

  const User({
    required this.id,
    required this.username,
    required this.nickname,
    this.avatar,
    this.signature = '',
    this.createdAt,
    this.lastSeen,
    this.online = false,
    this.role = 'user',
    this.status = 'active',
  });

  String get displayName => nickname.isNotEmpty ? nickname : username;

  bool get isAdmin => role == 'admin';

  String get roleLabel => isAdmin ? '管理员' : '普通用户';

  String get statusLabel => switch (status) {
    'active' => '正常',
    'banned' => '已封禁',
    'disabled' => '已停用',
    _ => status,
  };

  factory User.fromJson(Map<String, dynamic> j) => User(
    id: _asInt(j['id']),
    username: (j['username'] ?? '').toString(),
    nickname: (j['nickname'] ?? '').toString(),
    avatar: (j['avatar'] as String?)?.isEmpty ?? true
        ? null
        : j['avatar'] as String,
    signature: (j['signature'] ?? '').toString(),
    createdAt: _asDate(j['createdAt']),
    lastSeen: _asDate(j['lastSeen']),
    online: j['online'] == true,
    role: _asNonEmpty(j['role'], 'user'),
    status: _asNonEmpty(j['status'], 'active'),
  );

  User copyWith({
    bool? online,
    DateTime? lastSeen,
    String? role,
    String? status,
  }) => User(
    id: id,
    username: username,
    nickname: nickname,
    avatar: avatar,
    signature: signature,
    createdAt: createdAt,
    lastSeen: lastSeen ?? this.lastSeen,
    online: online ?? this.online,
    role: role ?? this.role,
    status: status ?? this.status,
  );
}

class LastMessage {
  final String type;
  final String preview;
  final DateTime? createdAt;
  final bool mine;
  final bool recalled;

  /// 群聊预览用：发送者（单聊可空）。
  final int? senderId;
  final String? senderNickname;

  const LastMessage({
    required this.type,
    required this.preview,
    this.createdAt,
    this.mine = false,
    this.recalled = false,
    this.senderId,
    this.senderNickname,
  });

  factory LastMessage.fromJson(Map<String, dynamic> j) => LastMessage(
    type: (j['type'] ?? 'text').toString(),
    // 容错：有的服务端只给 content 不给 preview
    preview: (j['preview'] ?? j['content'] ?? '').toString(),
    createdAt: _asDate(j['createdAt']),
    mine: j['mine'] == true,
    recalled: j['recalled'] == true,
    senderId: j['senderId'] == null ? null : _asInt(j['senderId']),
    senderNickname: (j['senderNickname'] ?? j['senderName'])?.toString(),
  );

  factory LastMessage.fromMessage(Message m) => LastMessage(
    type: m.type,
    preview: m.previewText,
    createdAt: m.createdAt,
    mine: m.mine,
    recalled: m.recalled,
    senderId: m.senderId,
    senderNickname: m.senderNickname,
  );
}

/// 会话 / 联系人列表项：user + unread + lastMessage
class UserSummary {
  User user;
  int unread;
  LastMessage? lastMessage;

  UserSummary({required this.user, this.unread = 0, this.lastMessage});

  factory UserSummary.fromJson(Map<String, dynamic> j) => UserSummary(
    user: User.fromJson(j),
    unread: _asInt(j['unread']),
    lastMessage: j['lastMessage'] is Map
        ? LastMessage.fromJson(
            Map<String, dynamic>.from(j['lastMessage'] as Map),
          )
        : null,
  );
}

class QuoteRef {
  final int id;
  final String type;
  final String content;
  final int? senderId;
  final bool recalled;

  const QuoteRef({
    required this.id,
    required this.type,
    required this.content,
    this.senderId,
    this.recalled = false,
  });

  factory QuoteRef.fromJson(Map<String, dynamic> j) => QuoteRef(
    id: _asInt(j['id']),
    type: (j['type'] ?? 'text').toString(),
    content: (j['content'] ?? j['preview'] ?? '').toString(),
    senderId: j['senderId'] == null ? null : _asInt(j['senderId']),
    recalled: j['recalled'] == true,
  );

  String get previewText {
    if (recalled) return '原消息已撤回';
    return switch (type) {
      'image' => '[图片]',
      'voice' => '[语音]',
      'video' => '[视频]',
      _ => content,
    };
  }
}

class Message {
  final int id;
  final int senderId;
  final int receiverId; // 单聊对方；群聊为 0
  final int? groupId; // 群聊消息所属群；单聊为 null
  final String type; // text | image | voice | video
  final String content;
  final String? mediaUrl;
  final String? mediaName;
  final num? duration; // 秒
  final int? quoteId;
  final QuoteRef? quote;
  final bool recalled;
  final DateTime? createdAt;
  final bool mine;

  /// 群聊 @ 的用户 id 列表（单聊为空）。
  final List<int> mentions;

  /// 单聊：对方已读时间，null = 未读（旧服务端无此字段时也为 null）。
  final DateTime? readAt;

  /// 群聊：已读人数（不含发送者）；null = 服务端未下发。
  final int? readCount;

  /// 群聊发送者昵称 / 头像（服务端下发时有，缺失时靠成员列表补）。
  final String? senderNickname;
  final String? senderAvatar;

  const Message({
    required this.id,
    required this.senderId,
    required this.receiverId,
    this.groupId,
    required this.type,
    this.content = '',
    this.mediaUrl,
    this.mediaName,
    this.duration,
    this.quoteId,
    this.quote,
    this.recalled = false,
    this.createdAt,
    this.mine = false,
    this.mentions = const [],
    this.readAt,
    this.readCount,
    this.senderNickname,
    this.senderAvatar,
  });

  bool get isGroup => groupId != null && groupId! > 0;

  factory Message.fromJson(Map<String, dynamic> j, {int? myId}) {
    final senderId = _asInt(j['senderId']);
    final groupId = j['groupId'] == null ? null : _asInt(j['groupId']);
    // mentions 容错：可能是 [1,2]，也可能是 [{userId:1}, …]
    final mentions = <int>[];
    final rawMentions = j['mentions'];
    if (rawMentions is List) {
      for (final e in rawMentions) {
        if (e is num) {
          mentions.add(e.toInt());
        } else if (e is Map) {
          final id = _asInt(e['userId'] ?? e['id']);
          if (id > 0) mentions.add(id);
        } else {
          final id = int.tryParse('$e');
          if (id != null) mentions.add(id);
        }
      }
    }
    // sender 可能是嵌套对象 {id, nickname, avatar}
    final sender = j['sender'] is Map
        ? Map<String, dynamic>.from(j['sender'] as Map)
        : null;
    return Message(
      id: _asInt(j['id']),
      senderId: senderId,
      receiverId: _asInt(j['receiverId']),
      groupId: (groupId == null || groupId <= 0) ? null : groupId,
      type: (j['type'] ?? 'text').toString(),
      content: (j['content'] ?? '').toString(),
      mediaUrl: (j['mediaUrl'] as String?)?.isEmpty ?? true
          ? null
          : j['mediaUrl'] as String,
      mediaName: j['mediaName']?.toString(),
      duration: j['duration'] is num ? j['duration'] as num : null,
      quoteId: j['quoteId'] == null ? null : _asInt(j['quoteId']),
      quote: j['quote'] is Map
          ? QuoteRef.fromJson(Map<String, dynamic>.from(j['quote'] as Map))
          : null,
      recalled: j['recalled'] == true,
      createdAt: _asDate(j['createdAt']),
      mine: j['mine'] == true || (myId != null && senderId == myId),
      mentions: mentions,
      readAt: _asDate(j['readAt']),
      readCount: j['readCount'] == null ? null : _asInt(j['readCount']),
      senderNickname:
          (j['senderNickname'] ?? j['senderName'] ?? sender?['nickname'])
              ?.toString(),
      senderAvatar: (j['senderAvatar'] ?? sender?['avatar'])?.toString(),
    );
  }

  Message copyWith({
    bool? recalled,
    DateTime? readAt,
    int? readCount,
    bool clearReadAt = false,
  }) => Message(
    id: id,
    senderId: senderId,
    receiverId: receiverId,
    groupId: groupId,
    type: type,
    content: content,
    mediaUrl: mediaUrl,
    mediaName: mediaName,
    duration: duration,
    quoteId: quoteId,
    quote: quote,
    recalled: recalled ?? this.recalled,
    createdAt: createdAt,
    mine: mine,
    mentions: mentions,
    readAt: clearReadAt ? null : (readAt ?? this.readAt),
    readCount: readCount ?? this.readCount,
    senderNickname: senderNickname,
    senderAvatar: senderAvatar,
  );

  String get previewText {
    if (recalled) return mine ? '你撤回了一条消息' : '对方撤回了一条消息';
    return switch (type) {
      'image' => '[图片]',
      'voice' => '[语音]',
      'video' => '[视频]',
      _ => content.replaceAll('\n', ' '),
    };
  }
}

class UploadResult {
  final String url;
  final String name;
  final int size;
  final String mime;
  final String kind;

  const UploadResult({
    required this.url,
    required this.name,
    required this.size,
    required this.mime,
    required this.kind,
  });

  factory UploadResult.fromJson(Map<String, dynamic> j) => UploadResult(
    url: (j['url'] ?? '').toString(),
    name: (j['name'] ?? '').toString(),
    size: _asInt(j['size']),
    mime: (j['mime'] ?? 'application/octet-stream').toString(),
    kind: (j['kind'] ?? '').toString(),
  );
}

/// 群成员：用户资料 + 群内角色。
class GroupMember {
  final User user;
  final String role; // owner | member（容错 admin 等未知值按 member 处理）
  final DateTime? joinedAt;

  const GroupMember({required this.user, this.role = 'member', this.joinedAt});

  bool get isOwner => role == 'owner';
  int get id => user.id;
  String get displayName => user.displayName;

  factory GroupMember.fromJson(Map<String, dynamic> j) {
    // 容错：成员可能是扁平用户对象，也可能是 {user: {...}, role: ...}
    final nested = j['user'] is Map
        ? Map<String, dynamic>.from(j['user'] as Map)
        : null;
    final base = nested ?? j;
    return GroupMember(
      user: User.fromJson({
        ...base,
        // 扁平写法里 userId 代替 id
        if (base['id'] == null && j['userId'] != null) 'id': j['userId'],
      }),
      role: _asNonEmpty(j['role'] ?? base['groupRole'], 'member'),
      joinedAt: _asDate(j['joinedAt']),
    );
  }
}

/// 群聊。列表接口给摘要（unread/lastMessage/memberCount/muted），
/// 详情接口多给 members。字段全部容错，旧服务端无群接口时不会走到这里。
class Group {
  final int id;
  String name;
  String announcement;
  final int ownerId;
  final String? avatar;
  int memberCount;
  int unread;
  bool muted; // 消息免打扰（我自己的设置）
  LastMessage? lastMessage;
  List<GroupMember> members; // 详情才有，列表为空
  final DateTime? createdAt;

  /// JSON 里是否带了 unread / muted（区分「没下发」与「下发了 0/false」，
  /// 合并时没下发就不覆盖本地值）。
  bool hasUnreadField = false;
  bool hasMutedField = false;

  Group({
    required this.id,
    required this.name,
    this.announcement = '',
    this.ownerId = 0,
    this.avatar,
    this.memberCount = 0,
    this.unread = 0,
    this.muted = false,
    this.lastMessage,
    this.members = const [],
    this.createdAt,
  });

  bool isOwner(int? myId) => myId != null && myId > 0 && ownerId == myId;

  /// 标题：群名（成员数），如「周末局（5）」。
  String get title =>
      memberCount > 0 ? '$name（$memberCount）' : name;

  GroupMember? memberOf(int userId) {
    for (final m in members) {
      if (m.id == userId) return m;
    }
    return null;
  }

  factory Group.fromJson(Map<String, dynamic> j) {
    final members = <GroupMember>[];
    final rawMembers = j['members'];
    if (rawMembers is List) {
      for (final e in rawMembers) {
        if (e is Map) {
          members.add(GroupMember.fromJson(Map<String, dynamic>.from(e)));
        }
      }
    }
    return Group(
      id: _asInt(j['id'] ?? j['groupId']),
      name: _asNonEmpty(j['name'], '群聊'),
      announcement: (j['announcement'] ?? '').toString().trim(),
      ownerId: _asInt(j['ownerId'] ?? j['creatorId']),
      avatar: (j['avatar'] as String?)?.isEmpty ?? true
          ? null
          : j['avatar'] as String,
      memberCount: j['memberCount'] != null
          ? _asInt(j['memberCount'])
          : members.length,
      unread: _asInt(j['unread'] ?? j['unreadCount']),
      muted: j['muted'] == true || j['mute'] == true,
      lastMessage: j['lastMessage'] is Map
          ? LastMessage.fromJson(
              Map<String, dynamic>.from(j['lastMessage'] as Map),
            )
          : null,
      members: members,
      createdAt: _asDate(j['createdAt']),
    )
      ..hasUnreadField = j.containsKey('unread') || j.containsKey('unreadCount')
      ..hasMutedField = j.containsKey('muted') || j.containsKey('mute');
  }

  /// 用详情接口的返回覆盖摘要字段（保留本地 unread/muted 除非详情也给了）。
  void mergeDetail(Group other) {
    name = other.name;
    announcement = other.announcement;
    if (other.members.isNotEmpty) {
      members = other.members;
      memberCount = other.memberCount > 0
          ? other.memberCount
          : other.members.length;
    } else if (other.memberCount > 0) {
      memberCount = other.memberCount;
    }
    if (other.lastMessage != null) lastMessage = other.lastMessage;
  }
}

/// 全局搜索结果项（GET /api/search/all）。
/// kind: message | user | group；跳转靠 peerId / groupId / messageId。
class SearchResultItem {
  final String kind;
  final int id; // messageId / userId / groupId（按 kind）
  final String title;
  final String subtitle;
  final int? peerId;
  final int? groupId;
  final int? messageId;
  final DateTime? createdAt;
  final String? avatar;
  final String? senderNickname;

  /// 单聊消息结果推断 peer 用（peerId 缺失时靠 sender/receiver + 我的 id）。
  final int? senderId;
  final int? receiverId;

  const SearchResultItem({
    required this.kind,
    required this.id,
    required this.title,
    this.subtitle = '',
    this.peerId,
    this.groupId,
    this.messageId,
    this.createdAt,
    this.avatar,
    this.senderNickname,
    this.senderId,
    this.receiverId,
  });

  String get kindLabel => switch (kind) {
    'user' => '联系人',
    'group' => '群聊',
    _ => '消息',
  };

  /// 容错解析：kind/type 字段叫法不一，标题可能在
  /// title/name/nickname/content/preview 里。
  factory SearchResultItem.fromJson(
    Map<String, dynamic> j, {
    String? fallbackKind,
  }) {
    var kind = (j['kind'] ?? j['type'] ?? fallbackKind ?? 'message')
        .toString()
        .toLowerCase();
    // 归一化别名
    kind = switch (kind) {
      'contact' || 'users' => 'user',
      'groups' => 'group',
      'messages' || 'text' || 'image' || 'voice' || 'video' => 'message',
      _ => kind,
    };
    final groupId = j['groupId'] == null ? null : _asInt(j['groupId']);
    final senderId = j['senderId'] == null ? null : _asInt(j['senderId']);
    final receiverId = j['receiverId'] == null
        ? null
        : _asInt(j['receiverId']);
    final peerId = j['peerId'] != null
        ? _asInt(j['peerId'])
        : (kind == 'user' ? _asInt(j['id'] ?? j['userId']) : null);
    final content = (j['content'] ?? j['preview'] ?? '').toString();
    final title = switch (kind) {
      'user' => _asNonEmpty(
        j['nickname'] ?? j['title'] ?? j['name'] ?? j['username'],
        '用户',
      ),
      'group' => _asNonEmpty(j['name'] ?? j['title'], '群聊'),
      _ => _asNonEmpty(
        j['title'] ?? j['groupName'] ?? j['peerNickname'] ??
            j['senderNickname'] ?? j['nickname'],
        groupId != null ? '群聊消息' : '聊天消息',
      ),
    };
    final subtitle = switch (kind) {
      'user' => _asNonEmpty(
        j['signature'] ?? j['subtitle'],
        (j['username'] ?? '').toString().isEmpty
            ? ''
            : '@${j['username']}',
      ),
      'group' => _asNonEmpty(
        j['subtitle'] ?? j['announcement'],
        j['memberCount'] != null ? '${_asInt(j['memberCount'])} 人' : '',
      ),
      _ => content,
    };
    return SearchResultItem(
      kind: kind,
      id: _asInt(j['id'] ?? j['messageId'] ?? j['userId'] ?? j['groupId']),
      title: title,
      subtitle: subtitle,
      peerId: peerId,
      groupId: kind == 'group'
          ? _asInt(j['id'] ?? j['groupId'])
          : groupId,
      messageId: kind == 'message'
          ? _asInt(j['messageId'] ?? j['id'])
          : null,
      createdAt: _asDate(j['createdAt']),
      avatar: (j['avatar'] as String?)?.isEmpty ?? true
          ? null
          : j['avatar'] as String,
      senderNickname: (j['senderNickname'] ?? j['senderName'])?.toString(),
      senderId: senderId,
      receiverId: receiverId,
    );
  }

  /// 单聊消息的对方 id：优先 peerId，否则用 sender/receiver 与我的 id 推断。
  int? peerIdFor(int? myId) {
    if (peerId != null && peerId! > 0) return peerId;
    if (senderId != null && senderId != myId) return senderId;
    if (receiverId != null && receiverId != myId) return receiverId;
    return null;
  }
}

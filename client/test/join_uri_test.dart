import 'package:flutter_test/flutter_test.dart';
import 'package:tmessage_client/models/models.dart';
import 'package:tmessage_client/services/join_uri.dart';

void main() {
  group('parseJoinUri', () {
    test('标准格式：server + invite', () {
      final target = parseJoinUri(
        'tmessage://join?server=192.168.1.10:3000&invite=ABC123',
      );
      expect(target.server, '192.168.1.10:3000');
      expect(target.inviteCode, 'ABC123');
    });

    test('无邀请码', () {
      final target = parseJoinUri('tmessage://join?server=chat.example.com');
      expect(target.server, 'chat.example.com');
      expect(target.inviteCode, isNull);
    });

    test('invite 为空视为无邀请码', () {
      final target = parseJoinUri(
        'tmessage://join?server=10.0.0.2:8080&invite=',
      );
      expect(target.inviteCode, isNull);
    });

    test('URL 编码的 server（带 scheme）', () {
      final target = parseJoinUri(
        'tmessage://join?server=https%3A%2F%2Fchat.example.com%3A8443&invite=x%20y',
      );
      expect(target.server, 'https://chat.example.com:8443');
      expect(target.inviteCode, 'x y');
    });

    test('大小写不敏感 + 多余参数忽略', () {
      final target = parseJoinUri(
        'TMESSAGE://JOIN?server=example.com&invite=code&foo=bar',
      );
      expect(target.server, 'example.com');
      expect(target.inviteCode, 'code');
    });

    test('inviteCode 别名', () {
      final target = parseJoinUri(
        'tmessage://join?server=example.com&inviteCode=zz9',
      );
      expect(target.inviteCode, 'zz9');
    });

    test('首尾空格容忍', () {
      final target = parseJoinUri(
        '  tmessage://join?server=example.com:3000  ',
      );
      expect(target.server, 'example.com:3000');
    });

    test('非 TMessage 码抛中文错误', () {
      expect(
        () => parseJoinUri('https://example.com/join?server=x'),
        throwsA(isA<FormatException>()),
      );
      expect(() => parseJoinUri('hello'), throwsA(isA<FormatException>()));
      expect(() => parseJoinUri(''), throwsA(isA<FormatException>()));
    });

    test('动作不是 join 抛错', () {
      expect(
        () => parseJoinUri('tmessage://chat?server=example.com'),
        throwsA(isA<FormatException>()),
      );
    });

    test('缺 server 抛错', () {
      expect(
        () => parseJoinUri('tmessage://join?invite=abc'),
        throwsA(isA<FormatException>()),
      );
      expect(
        () => parseJoinUri('tmessage://join'),
        throwsA(isA<FormatException>()),
      );
    });

    test('tryParseJoinUri 失败返回 null', () {
      expect(tryParseJoinUri('not a uri at all ::'), isNull);
      expect(
        tryParseJoinUri('tmessage://join?server=a.com'),
        const JoinTarget(server: 'a.com'),
      );
    });
  });

  group('群聊模型容错', () {
    test('Group 列表摘要解析', () {
      final g = Group.fromJson({
        'id': 7,
        'name': '周末局',
        'ownerId': 1,
        'memberCount': 5,
        'unread': 3,
        'muted': true,
        'announcement': '周六集合',
        'lastMessage': {
          'type': 'text',
          'preview': '好的',
          'senderId': 2,
          'senderNickname': '小明',
          'createdAt': '2026-12-26T12:00:00.000Z',
        },
      });
      expect(g.title, '周末局（5）');
      expect(g.unread, 3);
      expect(g.muted, isTrue);
      expect(g.isOwner(1), isTrue);
      expect(g.isOwner(2), isFalse);
      expect(g.lastMessage?.senderNickname, '小明');
    });

    test('Group 详情含 members（扁平与嵌套两种写法）', () {
      final g = Group.fromJson({
        'id': 7,
        'name': '周末局',
        'ownerId': 1,
        'members': [
          {'id': 1, 'username': 'zhangsan', 'nickname': '张三', 'role': 'owner'},
          {
            'user': {'id': 2, 'username': 'ming', 'nickname': '小明'},
            'role': 'member',
          },
          {'userId': 3, 'username': 'hong', 'nickname': '小红'},
        ],
      });
      expect(g.members.length, 3);
      expect(g.memberCount, 3);
      expect(g.members[0].isOwner, isTrue);
      expect(g.memberOf(2)?.displayName, '小明');
      expect(g.memberOf(3)?.displayName, '小红');
    });

    test('群消息 mentions/readCount/senderNickname', () {
      final m = Message.fromJson({
        'id': 10,
        'senderId': 2,
        'groupId': 7,
        'type': 'text',
        'content': '@张三 看一下',
        'mentions': [1],
        'readCount': 2,
        'senderNickname': '小明',
      }, myId: 1);
      expect(m.isGroup, isTrue);
      expect(m.mentions, [1]);
      expect(m.readCount, 2);
      expect(m.senderNickname, '小明');
      expect(m.mine, isFalse);
    });

    test('mentions 对象数组写法容错', () {
      final m = Message.fromJson({
        'id': 11,
        'senderId': 2,
        'groupId': 7,
        'type': 'text',
        'content': 'hi',
        'mentions': [
          {'userId': 1},
          {'id': 3},
        ],
      });
      expect(m.mentions, [1, 3]);
    });

    test('单聊 readAt 解析与 copyWith 更新', () {
      final m = Message.fromJson({
        'id': 12,
        'senderId': 1,
        'receiverId': 2,
        'type': 'text',
        'content': 'hi',
        'mine': true,
      });
      expect(m.readAt, isNull);
      final read = m.copyWith(readAt: DateTime(2026, 12, 26, 22));
      expect(read.readAt, isNotNull);
      expect(read.content, 'hi');
    });

    test('旧服务端消息（无新字段）不崩', () {
      final m = Message.fromJson({
        'id': 1,
        'senderId': 2,
        'receiverId': 1,
        'type': 'text',
        'content': 'old',
      }, myId: 1);
      expect(m.groupId, isNull);
      expect(m.mentions, isEmpty);
      expect(m.readAt, isNull);
      expect(m.readCount, isNull);
    });
  });

  group('搜索结果容错', () {
    test('消息结果（群）', () {
      final r = SearchResultItem.fromJson({
        'type': 'message',
        'id': 99,
        'groupId': 7,
        'groupName': '周末局',
        'content': '周六去爬山',
        'senderNickname': '小明',
      });
      expect(r.kind, 'message');
      expect(r.groupId, 7);
      expect(r.messageId, 99);
      expect(r.title, '周末局');
      expect(r.subtitle, '周六去爬山');
    });

    test('单聊消息 peer 推断', () {
      final r = SearchResultItem.fromJson({
        'type': 'message',
        'id': 5,
        'senderId': 2,
        'receiverId': 1,
        'content': 'hi',
      });
      expect(r.peerIdFor(1), 2);
      expect(r.peerIdFor(2), 1);
    });

    test('联系人 / 群聊结果', () {
      final u = SearchResultItem.fromJson(
        {'id': 2, 'username': 'ming', 'nickname': '小明'},
        fallbackKind: 'user',
      );
      expect(u.kind, 'user');
      expect(u.title, '小明');
      expect(u.subtitle, '@ming');
      final g = SearchResultItem.fromJson(
        {'id': 7, 'name': '周末局', 'memberCount': 5},
        fallbackKind: 'group',
      );
      expect(g.kind, 'group');
      expect(g.groupId, 7);
      expect(g.subtitle, '5 人');
    });
  });
}

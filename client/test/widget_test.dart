import 'package:flutter_test/flutter_test.dart';
import 'package:tmessage_client/api/api_client.dart';
import 'package:tmessage_client/models/models.dart';
import 'package:tmessage_client/services/app_state.dart';

void main() {
  group('normalizeServerUrl', () {
    test('自动补 http:// 前缀', () {
      expect(
        normalizeServerUrl('192.168.1.10:3000'),
        'http://192.168.1.10:3000',
      );
      expect(normalizeServerUrl('chat.example.com'), 'http://chat.example.com');
    });
    test('去尾斜杠、保留 https', () {
      expect(
        normalizeServerUrl('https://chat.example.com/'),
        'https://chat.example.com',
      );
      expect(
        normalizeServerUrl('  http://10.0.0.2:8080/// '),
        'http://10.0.0.2:8080',
      );
    });
    test('支持路径前缀', () {
      expect(normalizeServerUrl('example.com/tm/'), 'http://example.com/tm');
    });
    test('非法输入抛中文错误', () {
      expect(() => normalizeServerUrl(''), throwsA(isA<ApiException>()));
      expect(
        () => normalizeServerUrl('ftp://x.com'),
        throwsA(isA<ApiException>()),
      );
    });
  });

  group('多服务器 token 隔离', () {
    test('不同服务器 key 不同且稳定', () {
      final a = AppState.tokenKeyFor('http://192.168.1.10:3000');
      final b = AppState.tokenKeyFor('http://chat.example.com');
      expect(a, isNot(b));
      expect(AppState.tokenKeyFor('http://192.168.1.10:3000'), a);
      expect(a, startsWith('tmessage.token.'));
    });
  });

  group('模型解析', () {
    test('Message 预览与 mine', () {
      final m = Message.fromJson({
        'id': 5,
        'senderId': 2,
        'receiverId': 1,
        'type': 'image',
        'mediaUrl': '/uploads/a.jpg',
        'createdAt': '2026-12-26T12:00:00.000Z',
      }, myId: 1);
      expect(m.mine, isFalse);
      expect(m.previewText, '[图片]');
    });
    test('撤回预览', () {
      final m = Message.fromJson({
        'id': 6,
        'senderId': 1,
        'receiverId': 2,
        'type': 'text',
        'content': 'hi',
        'recalled': true,
        'mine': true,
      });
      expect(m.previewText, '你撤回了一条消息');
    });
  });
}

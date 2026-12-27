import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:http/http.dart' as http;

/// 一条 SSE 事件：event 名 + 解析后的 JSON data。
class SseEvent {
  final String type; // message | recall | delete | typing | presence | user:new | user:update | announcement
  final Map<String, dynamic> data;
  const SseEvent(this.type, this.data);
}

/// GET /api/events 长连接，断线指数退避自动重连（1s → 2s → 4s … 上限 30s，带抖动）。
class SseService {
  final String baseUrl;
  final String token;
  final void Function(SseEvent event) onEvent;

  /// 重连成功（非首次连接）时回调，用于刷新会话列表与当前会话增量。
  final void Function()? onReconnected;
  final void Function(bool connected)? onConnectionChanged;

  SseService({
    required this.baseUrl,
    required this.token,
    required this.onEvent,
    this.onReconnected,
    this.onConnectionChanged,
  });

  bool _stopped = false;
  bool _everConnected = false;
  http.Client? _client;
  StreamSubscription<String>? _sub;
  Timer? _retryTimer;
  int _attempt = 0;

  bool get connected => _sub != null;

  void start() {
    _stopped = false;
    _connect();
  }

  void stop() {
    _stopped = true;
    _retryTimer?.cancel();
    _sub?.cancel();
    _sub = null;
    _client?.close();
    _client = null;
  }

  Future<void> _connect() async {
    if (_stopped) return;
    _client?.close();
    final client = http.Client();
    _client = client;
    try {
      final req = http.Request('GET', Uri.parse('$baseUrl/api/events'))
        ..headers.addAll({
          'Authorization': 'Bearer $token',
          'Accept': 'text/event-stream',
          'Cache-Control': 'no-cache',
        });
      final res = await client.send(req).timeout(const Duration(seconds: 15));
      if (_stopped) return;
      if (res.statusCode != 200) {
        // 401 等：不无限重试也无妨，退避后重试；登录失效由 REST 请求发现并处理
        throw StateError('SSE HTTP ${res.statusCode}');
      }
      _attempt = 0;
      final wasReconnect = _everConnected;
      _everConnected = true;
      onConnectionChanged?.call(true);
      if (wasReconnect) onReconnected?.call();

      var eventType = 'message';
      final dataLines = <String>[];
      void dispatch() {
        if (dataLines.isEmpty) return;
        final raw = dataLines.join('\n');
        dataLines.clear();
        try {
          final decoded = jsonDecode(raw);
          if (decoded is Map) {
            onEvent(SseEvent(eventType, Map<String, dynamic>.from(decoded)));
          }
        } catch (_) {
          // 忽略无法解析的心跳/注释
        }
        eventType = 'message';
      }

      _sub = res.stream
          .transform(utf8.decoder)
          .transform(const LineSplitter())
          .listen(
            (line) {
              if (line.isEmpty) {
                dispatch();
              } else if (line.startsWith(':')) {
                // 心跳注释，忽略
              } else if (line.startsWith('event:')) {
                eventType = line.substring(6).trim();
              } else if (line.startsWith('data:')) {
                dataLines.add(line.substring(5).trimLeft());
              }
            },
            onError: (_) => _scheduleReconnect(),
            onDone: _scheduleReconnect,
            cancelOnError: true,
          );
    } catch (_) {
      _scheduleReconnect();
    }
  }

  void _scheduleReconnect() {
    _sub?.cancel();
    _sub = null;
    _client?.close();
    _client = null;
    if (_stopped) return;
    onConnectionChanged?.call(false);
    _attempt++;
    final base = min(30, pow(2, _attempt - 1)).toInt(); // 1,2,4,8,16,30
    final jitterMs = Random().nextInt(500);
    _retryTimer?.cancel();
    _retryTimer = Timer(
      Duration(seconds: base, milliseconds: jitterMs),
      _connect,
    );
  }
}

import 'dart:io';

import 'package:audioplayers/audioplayers.dart';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:path_provider/path_provider.dart';

/// 全局单例语音播放器：同一时间只播一条。
///
/// audioplayers 6.8 的 UrlSource 不支持自定义请求头，而服务端 /uploads
/// 需要 Authorization，所以先带头下载到临时缓存文件再本地播放
/// （语音文件小，下载即播；同一条重复播放走缓存）。
class VoicePlayer extends ChangeNotifier {
  final AudioPlayer _player = AudioPlayer();
  int? playingMessageId;
  bool _isPlaying = false;

  VoicePlayer() {
    _player.onPlayerComplete.listen((_) {
      playingMessageId = null;
      _isPlaying = false;
      notifyListeners();
    });
    _player.onPlayerStateChanged.listen((s) {
      _isPlaying = s == PlayerState.playing;
      notifyListeners();
    });
  }

  bool isPlayingMessage(int id) => playingMessageId == id && _isPlaying;

  Future<File> _downloadToCache(
    int messageId,
    String url,
    Map<String, String> headers,
  ) async {
    final dir = await getTemporaryDirectory();
    final ext = url.split('.').last.split('?').first;
    final file = File(
      '${dir.path}/tmessage_voice_cache_${messageId}_${url.hashCode.abs()}.$ext',
    );
    if (await file.exists() && await file.length() > 0) return file;
    final res = await http
        .get(Uri.parse(url), headers: headers)
        .timeout(const Duration(seconds: 30));
    if (res.statusCode != 200) {
      throw StateError('语音下载失败（${res.statusCode}）');
    }
    await file.writeAsBytes(res.bodyBytes, flush: true);
    return file;
  }

  Future<void> toggle({
    required int messageId,
    required String url,
    required Map<String, String> headers,
  }) async {
    if (playingMessageId == messageId && _isPlaying) {
      await _player.pause();
      return;
    }
    if (playingMessageId == messageId && !_isPlaying) {
      await _player.resume();
      return;
    }
    playingMessageId = messageId;
    notifyListeners();
    try {
      final file = await _downloadToCache(messageId, url, headers);
      await _player.stop();
      await _player.play(DeviceFileSource(file.path));
    } catch (_) {
      playingMessageId = null;
      notifyListeners();
      rethrow;
    }
  }

  Future<void> stop() async {
    playingMessageId = null;
    await _player.stop();
    notifyListeners();
  }
}

final voicePlayer = VoicePlayer();

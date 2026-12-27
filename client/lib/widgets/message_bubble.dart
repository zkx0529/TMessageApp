import 'package:material_ui/material_ui.dart';

import '../app_theme.dart';
import '../models/models.dart';
import '../pages/media_viewer.dart';
import '../services/app_state.dart';
import '../services/voice_player.dart';
import 'common.dart';

/// 一条消息：头像 + 气泡（文本/图片/语音/视频/撤回提示/引用）。
/// 群聊时 [peer] 传发送者，[showSenderName] 显示昵称；
/// [readLabel] 为自己消息下方的已读状态（已读/未读/x人已读）；
/// [highlighted] 为搜索定位高亮。
class MessageBubble extends StatelessWidget {
  final AppState state;
  final Message message;
  final User peer;
  final VoidCallback? onLongPress;
  final bool showSenderName;
  final String? readLabel;
  final bool highlighted;

  const MessageBubble({
    super.key,
    required this.state,
    required this.message,
    required this.peer,
    this.onLongPress,
    this.showSenderName = false,
    this.readLabel,
    this.highlighted = false,
  });

  @override
  Widget build(BuildContext context) {
    final m = message;
    if (m.recalled) {
      final who = m.mine
          ? '你'
          : (showSenderName
                ? (m.senderNickname?.isNotEmpty == true
                      ? m.senderNickname!
                      : peer.displayName)
                : '对方');
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: Center(
          child: Text(
            '$who撤回了一条消息',
            style: const TextStyle(fontSize: 12.5, color: TmColors.muted),
          ),
        ),
      );
    }
    final me = state.me!;
    final avatarUser = m.mine ? me : peer;
    final avatar = TmAvatar(
      user: avatarUser,
      size: 40,
      imageUrl: state.mediaUrl(avatarUser.avatar),
      headers: state.mediaHeaders,
    );
    final maxWidth = MediaQuery.sizeOf(context).width * 0.68;
    final senderName = m.senderNickname?.isNotEmpty == true
        ? m.senderNickname!
        : peer.displayName;
    final bubble = ConstrainedBox(
      constraints: BoxConstraints(maxWidth: maxWidth > 560 ? 560 : maxWidth),
      child: Column(
        crossAxisAlignment: m.mine
            ? CrossAxisAlignment.end
            : CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          if (showSenderName && !m.mine)
            Padding(
              padding: const EdgeInsets.only(left: 2, bottom: 3),
              child: Text(
                senderName,
                style: const TextStyle(fontSize: 12, color: TmColors.muted),
              ),
            ),
          GestureDetector(
            onLongPress: onLongPress,
            onSecondaryTap: onLongPress, // Windows 右键同样弹出菜单
            child: Container(
              decoration: highlighted
                  ? BoxDecoration(
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(
                        color: Theme.of(context).colorScheme.primary,
                        width: 2,
                      ),
                    )
                  : null,
              padding: highlighted ? const EdgeInsets.all(2) : null,
              child: _content(context),
            ),
          ),
          if (m.mine && readLabel != null)
            Padding(
              padding: const EdgeInsets.only(top: 3, right: 2),
              child: Text(
                readLabel!,
                style: TextStyle(
                  fontSize: 11,
                  color: readLabel == '未读'
                      ? TmColors.muted
                      : TmColors.greenDark,
                ),
              ),
            ),
        ],
      ),
    );
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 5),
      child: Row(
        mainAxisAlignment: m.mine
            ? MainAxisAlignment.end
            : MainAxisAlignment.start,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: m.mine
            ? [bubble, const SizedBox(width: 10), avatar]
            : [avatar, const SizedBox(width: 10), bubble],
      ),
    );
  }

  Widget _content(BuildContext context) {
    final m = message;
    switch (m.type) {
      case 'image':
        return _imageBubble(context);
      case 'video':
        return _videoBubble(context);
      case 'voice':
        return _voiceBubble(context);
      default:
        return _textBubble(context);
    }
  }

  BoxDecoration _decoration({bool media = false}) => BoxDecoration(
    color: media
        ? Colors.transparent
        : (message.mine ? TmColors.bubbleMe : Colors.white),
    borderRadius: BorderRadius.circular(8),
  );

  Widget? _quoteBar() {
    final q = message.quote;
    if (q == null) return null;
    return Container(
      margin: const EdgeInsets.only(bottom: 6),
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
      decoration: BoxDecoration(
        color: Colors.black.withValues(alpha: 0.06),
        borderRadius: BorderRadius.circular(5),
        border: const Border(left: BorderSide(color: TmColors.green, width: 3)),
      ),
      child: Text(
        q.previewText,
        maxLines: 2,
        overflow: TextOverflow.ellipsis,
        style: const TextStyle(fontSize: 12.5, color: TmColors.text2),
      ),
    );
  }

  Widget _textBubble(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
      decoration: _decoration(),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          if (_quoteBar() != null) _quoteBar()!,
          SelectableText(
            message.content,
            style: const TextStyle(
              fontSize: 15.5,
              color: TmColors.text,
              height: 1.4,
            ),
          ),
        ],
      ),
    );
  }

  Widget _imageBubble(BuildContext context) {
    final url = state.mediaUrl(message.mediaUrl);
    return Column(
      crossAxisAlignment: message.mine
          ? CrossAxisAlignment.end
          : CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        if (_quoteBar() != null)
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
            decoration: _decoration(),
            child: _quoteBar(),
          ),
        InkWell(
          onTap: () => Navigator.of(context).push(
            MaterialPageRoute(
              builder: (_) =>
                  ImageViewerPage(url: url, headers: state.mediaHeaders),
            ),
          ),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(8),
            child: Image.network(
              url,
              headers: state.mediaHeaders,
              width: 220,
              fit: BoxFit.cover,
              loadingBuilder: (_, child, progress) => progress == null
                  ? child
                  : Container(
                      width: 220,
                      height: 160,
                      color: const Color(0xFFE4E7EA),
                      alignment: Alignment.center,
                      child: const CircularProgressIndicator(strokeWidth: 2.5),
                    ),
              errorBuilder: (_, _, _) => Container(
                width: 220,
                height: 140,
                color: const Color(0xFFE4E7EA),
                alignment: Alignment.center,
                child: const Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(Icons.broken_image_outlined, color: TmColors.muted),
                    SizedBox(height: 6),
                    Text(
                      '图片加载失败',
                      style: TextStyle(fontSize: 12.5, color: TmColors.muted),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }

  Widget _videoBubble(BuildContext context) {
    final url = state.mediaUrl(message.mediaUrl);
    final dur = message.duration;
    return InkWell(
      onTap: () => Navigator.of(context).push(
        MaterialPageRoute(
          builder: (_) => VideoPlayerPage(
            url: url,
            headers: state.mediaHeaders,
            title: message.mediaName,
          ),
        ),
      ),
      child: Container(
        width: 240,
        height: 150,
        decoration: BoxDecoration(
          color: const Color(0xFF22262B),
          borderRadius: BorderRadius.circular(8),
        ),
        child: Stack(
          children: [
            const Center(
              child: Icon(
                Icons.play_circle_fill,
                size: 52,
                color: Colors.white70,
              ),
            ),
            Positioned(
              left: 10,
              bottom: 8,
              right: 10,
              child: Row(
                children: [
                  const Icon(
                    Icons.videocam_outlined,
                    size: 16,
                    color: Colors.white70,
                  ),
                  const SizedBox(width: 4),
                  Expanded(
                    child: Text(
                      message.mediaName ?? '视频',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 12,
                        color: Colors.white70,
                      ),
                    ),
                  ),
                  if (dur != null && dur > 0)
                    Text(
                      '${(dur ~/ 60)}:${(dur % 60).toInt().toString().padLeft(2, '0')}',
                      style: const TextStyle(
                        fontSize: 12,
                        color: Colors.white70,
                      ),
                    ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _voiceBubble(BuildContext context) {
    final dur = (message.duration ?? 0).toDouble();
    final seconds = dur > 0 ? dur.ceil() : 1;
    // 气泡宽度随语音时长变化（微信式）
    final width = 90.0 + (seconds.clamp(1, 60) * 2.2);
    return ListenableBuilder(
      listenable: voicePlayer,
      builder: (context, _) {
        final playing = voicePlayer.isPlayingMessage(message.id);
        return InkWell(
          onTap: () async {
            try {
              await voicePlayer.toggle(
                messageId: message.id,
                url: state.mediaUrl(message.mediaUrl),
                headers: state.mediaHeaders,
              );
            } catch (_) {
              if (context.mounted) showToast(context, '语音播放失败');
            }
          },
          child: Container(
            width: width,
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            decoration: _decoration(),
            child: Row(
              mainAxisAlignment: message.mine
                  ? MainAxisAlignment.end
                  : MainAxisAlignment.start,
              children: [
                if (!message.mine) ...[
                  _VoiceWaves(playing: playing, flip: false),
                  const Spacer(),
                  Text(
                    '$seconds″',
                    style: const TextStyle(
                      fontSize: 13.5,
                      color: TmColors.text2,
                    ),
                  ),
                ] else ...[
                  Text(
                    '$seconds″',
                    style: const TextStyle(
                      fontSize: 13.5,
                      color: TmColors.text2,
                    ),
                  ),
                  const Spacer(),
                  _VoiceWaves(playing: playing, flip: true),
                ],
              ],
            ),
          ),
        );
      },
    );
  }
}

class _VoiceWaves extends StatefulWidget {
  final bool playing;
  final bool flip;
  const _VoiceWaves({required this.playing, required this.flip});

  @override
  State<_VoiceWaves> createState() => _VoiceWavesState();
}

class _VoiceWavesState extends State<_VoiceWaves>
    with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 900),
  );

  @override
  void didUpdateWidget(_VoiceWaves old) {
    super.didUpdateWidget(old);
    if (widget.playing && !_c.isAnimating) {
      _c.repeat(reverse: true);
    } else if (!widget.playing && _c.isAnimating) {
      _c.stop();
      _c.value = 0;
    }
  }

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final bars = [6.0, 11.0, 16.0, 11.0, 6.0];
    final ordered = widget.flip ? bars.reversed.toList() : bars;
    return AnimatedBuilder(
      animation: _c,
      builder: (_, _) => Row(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          for (var i = 0; i < ordered.length; i++)
            Container(
              width: 3,
              height: widget.playing
                  ? ordered[i] * (0.45 + 0.55 * ((_c.value + i / 5) % 1))
                  : ordered[i],
              margin: const EdgeInsets.symmetric(horizontal: 1.2),
              decoration: BoxDecoration(
                color: TmColors.text2,
                borderRadius: BorderRadius.circular(2),
              ),
            ),
        ],
      ),
    );
  }
}

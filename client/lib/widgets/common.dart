import 'package:material_ui/material_ui.dart';

import '../app_theme.dart';
import '../models/models.dart';

String _two(int n) => n.toString().padLeft(2, '0');

/// 会话列表时间：今天 HH:mm / 昨天 / 星期X / M月d日 / yyyy年M月d日
String formatListTime(DateTime? t) {
  if (t == null) return '';
  final now = DateTime.now();
  final today = DateTime(now.year, now.month, now.day);
  final day = DateTime(t.year, t.month, t.day);
  final diff = today.difference(day).inDays;
  if (diff == 0) return '${_two(t.hour)}:${_two(t.minute)}';
  if (diff == 1) return '昨天';
  if (diff < 7 && diff > 0) {
    return '星期${'一二三四五六日'[t.weekday - 1]}';
  }
  if (t.year == now.year) return '${t.month}月${t.day}日';
  return '${t.year}年${t.month}月${t.day}日';
}

/// 聊天页时间分隔：M月d日 HH:mm（今天只显示 HH:mm）
String formatChatTime(DateTime? t) {
  if (t == null) return '';
  final now = DateTime.now();
  final hm = '${_two(t.hour)}:${_two(t.minute)}';
  if (t.year == now.year && t.month == now.month && t.day == now.day) {
    return hm;
  }
  final yesterday = now.subtract(const Duration(days: 1));
  if (t.year == yesterday.year &&
      t.month == yesterday.month &&
      t.day == yesterday.day) {
    return '昨天 $hm';
  }
  if (t.year == now.year) return '${t.month}月${t.day}日 $hm';
  return '${t.year}年${t.month}月${t.day}日 $hm';
}

/// 最后活跃：刚刚 / x分钟前 / x小时前 / x天前 / 日期
String formatLastSeen(DateTime? t) {
  if (t == null) return '离线';
  final diff = DateTime.now().difference(t);
  if (diff.inMinutes < 1) return '刚刚活跃';
  if (diff.inMinutes < 60) return '${diff.inMinutes}分钟前活跃';
  if (diff.inHours < 24) return '${diff.inHours}小时前活跃';
  if (diff.inDays < 30) return '${diff.inDays}天前活跃';
  return '${t.year}年${t.month}月${t.day}日活跃';
}

const _avatarPalette = <Color>[
  Color(0xFF07C160),
  Color(0xFF2B7FFF),
  Color(0xFFFF8A3D),
  Color(0xFF9B5DE5),
  Color(0xFFF15BB5),
  Color(0xFF00B8A9),
  Color(0xFFEF476F),
  Color(0xFF5A7D2A),
  Color(0xFF4361EE),
  Color(0xFFB5651D),
];

Color avatarColor(User user) {
  final seed = user.username.isNotEmpty ? user.username : '${user.id}';
  var hash = 0;
  for (final c in seed.codeUnits) {
    hash = (hash * 31 + c) & 0x7fffffff;
  }
  return _avatarPalette[hash % _avatarPalette.length];
}

/// 圆角方形头像（与网页版一致），图片带 Authorization 头加载。
class TmAvatar extends StatelessWidget {
  final User user;
  final double size;
  final String? imageUrl;
  final Map<String, String> headers;
  final bool showOnlineDot;

  const TmAvatar({
    super.key,
    required this.user,
    this.size = 48,
    required this.imageUrl,
    required this.headers,
    this.showOnlineDot = false,
  });

  @override
  Widget build(BuildContext context) {
    final radius = BorderRadius.circular(size * 0.26);
    final name = user.displayName;
    final initial = name.isEmpty ? '?' : name.characters.first;
    Widget inner;
    if (imageUrl != null && imageUrl!.isNotEmpty) {
      inner = Image.network(
        imageUrl!,
        headers: headers,
        width: size,
        height: size,
        fit: BoxFit.cover,
        errorBuilder: (_, _, _) => _fallback(initial, radius),
      );
    } else {
      inner = _fallback(initial, radius);
    }
    final avatar = ClipRRect(
      borderRadius: radius,
      child: SizedBox(width: size, height: size, child: inner),
    );
    if (!showOnlineDot) return avatar;
    return Stack(
      clipBehavior: Clip.none,
      children: [
        avatar,
        Positioned(
          right: -2,
          bottom: -2,
          child: Container(
            width: size * 0.28,
            height: size * 0.28,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: user.online ? TmColors.green : const Color(0xFFC9CED4),
              border: Border.all(color: Colors.white, width: 2),
            ),
          ),
        ),
      ],
    );
  }

  Widget _fallback(String initial, BorderRadius radius) {
    return Container(
      decoration: BoxDecoration(color: avatarColor(user), borderRadius: radius),
      alignment: Alignment.center,
      child: Text(
        initial,
        style: TextStyle(
          color: Colors.white,
          fontSize: size * 0.42,
          fontWeight: FontWeight.w600,
        ),
      ),
    );
  }
}

class EmptyState extends StatelessWidget {
  final IconData icon;
  final String title;
  final String? subtitle;
  const EmptyState({
    super.key,
    required this.icon,
    required this.title,
    this.subtitle,
  });

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 56, color: TmColors.muted),
            const SizedBox(height: 14),
            Text(
              title,
              style: const TextStyle(
                fontSize: 16,
                color: TmColors.text2,
                fontWeight: FontWeight.w600,
              ),
            ),
            if (subtitle != null) ...[
              const SizedBox(height: 6),
              Text(
                subtitle!,
                textAlign: TextAlign.center,
                style: const TextStyle(fontSize: 13.5, color: TmColors.muted),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

void showToast(BuildContext context, String message) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(message)));
}

/// 收到新公告时的即时提示（停留久一点，可手动关闭）。
void showAnnouncementToast(BuildContext context, String text) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(
      SnackBar(
        content: Row(
          children: [
            const Icon(
              Icons.campaign_outlined,
              color: Colors.white,
              size: 20,
            ),
            const SizedBox(width: 10),
            Expanded(child: Text('公告：$text')),
          ],
        ),
        duration: const Duration(seconds: 8),
        action: SnackBarAction(label: '知道了', onPressed: () {}),
      ),
    );
}

/// 服务器公告展示：登录页用卡片样式（[card] = true，全文），
/// 主界面用顶部横幅样式（最多两行，点击看全文，可关闭）。
class AnnouncementBanner extends StatelessWidget {
  final String text;
  final bool card;
  final VoidCallback? onDismiss;

  const AnnouncementBanner({
    super.key,
    required this.text,
    this.card = false,
    this.onDismiss,
  });

  void _showFull(BuildContext context) {
    showDialog<void>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Row(
          children: [
            Icon(Icons.campaign_outlined),
            SizedBox(width: 8),
            Text('服务器公告'),
          ],
        ),
        content: SingleChildScrollView(child: SelectableText(text)),
        actions: [
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext),
            style: FilledButton.styleFrom(minimumSize: const Size(88, 44)),
            child: const Text('知道了'),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final primary = Theme.of(context).colorScheme.primary;
    final content = Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Icon(Icons.campaign_outlined, color: primary, size: 20),
        const SizedBox(width: 10),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                '公告',
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w700,
                  color: tmShiftLightness(primary, -0.06),
                ),
              ),
              const SizedBox(height: 2),
              Text(
                text,
                maxLines: card ? null : 2,
                overflow: card ? null : TextOverflow.ellipsis,
                style: const TextStyle(
                  fontSize: 13.5,
                  color: TmColors.text,
                  height: 1.45,
                ),
              ),
            ],
          ),
        ),
        if (onDismiss != null)
          IconButton(
            icon: const Icon(Icons.close, size: 18, color: TmColors.text2),
            tooltip: '关闭公告',
            visualDensity: VisualDensity.compact,
            onPressed: onDismiss,
          ),
      ],
    );
    final decoration = BoxDecoration(
      color: tmSoftOf(primary),
      borderRadius: card ? BorderRadius.circular(14) : BorderRadius.zero,
      border: card
          ? Border.all(color: primary.withValues(alpha: 0.35))
          : Border(
              bottom: BorderSide(color: primary.withValues(alpha: 0.25)),
            ),
    );
    return Material(
      color: Colors.transparent,
      child: InkWell(
        onTap: card ? null : () => _showFull(context),
        child: Container(
          decoration: decoration,
          padding: EdgeInsets.fromLTRB(14, 10, onDismiss != null ? 4 : 14, 10),
          child: content,
        ),
      ),
    );
  }
}

/// TMessage 标志：主色渐变圆角方块 + 白色对话气泡（与网页版 logo-mark 一致）。
/// 默认随当前服务器主题色；[color] 可固定颜色（如服务器选择页的深绿底上）。
class LogoMark extends StatelessWidget {
  final double size;
  final Color? color;
  const LogoMark({super.key, this.size = 74, this.color});

  @override
  Widget build(BuildContext context) {
    final primary = color ?? Theme.of(context).colorScheme.primary;
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(size * 0.31),
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [
            tmShiftLightness(primary, 0.16),
            primary,
            tmShiftLightness(primary, -0.08),
          ],
        ),
        boxShadow: [
          BoxShadow(
            color: primary.withValues(alpha: 0.45),
            blurRadius: 24,
            offset: const Offset(0, 10),
          ),
        ],
      ),
      child: Icon(
        Icons.chat_bubble_rounded,
        color: Colors.white,
        size: size * 0.54,
      ),
    );
  }
}

/// 群头像：有图用图，无图用群名首字 + 按群 id 取色的圆角方块，
/// 右下角小群聊图标与单聊头像区分。
class TmGroupAvatar extends StatelessWidget {
  final Group group;
  final double size;
  final String? imageUrl;
  final Map<String, String> headers;

  const TmGroupAvatar({
    super.key,
    required this.group,
    this.size = 50,
    required this.imageUrl,
    required this.headers,
  });

  @override
  Widget build(BuildContext context) {
    final radius = BorderRadius.circular(size * 0.26);
    final initial = group.name.isEmpty ? '群' : group.name.characters.first;
    final color = _avatarPalette[group.id.abs() % _avatarPalette.length];
    Widget inner;
    if (imageUrl != null && imageUrl!.isNotEmpty) {
      inner = Image.network(
        imageUrl!,
        headers: headers,
        width: size,
        height: size,
        fit: BoxFit.cover,
        errorBuilder: (_, _, _) => _fallback(initial, color),
      );
    } else {
      inner = _fallback(initial, color);
    }
    return Stack(
      clipBehavior: Clip.none,
      children: [
        ClipRRect(
          borderRadius: radius,
          child: SizedBox(width: size, height: size, child: inner),
        ),
        Positioned(
          right: -2,
          bottom: -2,
          child: Container(
            width: size * 0.34,
            height: size * 0.34,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: Colors.white,
              border: Border.all(color: TmColors.line),
            ),
            child: Icon(
              Icons.groups,
              size: size * 0.22,
              color: TmColors.text2,
            ),
          ),
        ),
      ],
    );
  }

  Widget _fallback(String initial, Color color) {
    return Container(
      color: color,
      alignment: Alignment.center,
      child: Text(
        initial,
        style: TextStyle(
          color: Colors.white,
          fontSize: size * 0.42,
          fontWeight: FontWeight.w600,
        ),
      ),
    );
  }
}

/// 关键词高亮文本（搜索结果用）：命中片段加粗 + 主题色底。
class HighlightText extends StatelessWidget {
  final String text;
  final String keyword;
  final TextStyle? style;
  final int? maxLines;

  const HighlightText({
    super.key,
    required this.text,
    required this.keyword,
    this.style,
    this.maxLines = 1,
  });

  @override
  Widget build(BuildContext context) {
    final base = style ?? const TextStyle(fontSize: 15, color: TmColors.text);
    final kw = keyword.trim();
    if (kw.isEmpty || text.isEmpty) {
      return Text(
        text,
        maxLines: maxLines,
        overflow: TextOverflow.ellipsis,
        style: base,
      );
    }
    final primary = Theme.of(context).colorScheme.primary;
    final lowerText = text.toLowerCase();
    final lowerKw = kw.toLowerCase();
    final spans = <TextSpan>[];
    var start = 0;
    while (true) {
      final idx = lowerText.indexOf(lowerKw, start);
      if (idx < 0) {
        if (start < text.length) spans.add(TextSpan(text: text.substring(start)));
        break;
      }
      if (idx > start) spans.add(TextSpan(text: text.substring(start, idx)));
      spans.add(
        TextSpan(
          text: text.substring(idx, idx + kw.length),
          style: TextStyle(
            color: tmShiftLightness(primary, -0.08),
            fontWeight: FontWeight.w700,
            backgroundColor: tmSoftOf(primary),
          ),
        ),
      );
      start = idx + kw.length;
    }
    return Text.rich(
      TextSpan(style: base, children: spans),
      maxLines: maxLines,
      overflow: TextOverflow.ellipsis,
    );
  }
}

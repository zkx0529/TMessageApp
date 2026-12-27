import 'package:material_ui/material_ui.dart';

import '../app_theme.dart';
import '../models/models.dart';
import '../services/app_state.dart';
import '../widgets/common.dart';
import 'create_group_page.dart';
import 'search_page.dart';

/// 会话列表：单聊 + 群聊合并，按最后消息时间倒序。
/// 顶部搜索栏打开全局搜索，右上角「+」发起群聊。
class ConversationsPage extends StatefulWidget {
  final AppState state;
  final int? selectedPeerId;
  final int? selectedGroupId;
  final void Function(int peerId, {int? highlightMessageId}) onOpenChat;
  final void Function(int groupId, {int? highlightMessageId}) onOpenGroup;
  const ConversationsPage({
    super.key,
    required this.state,
    required this.onOpenChat,
    required this.onOpenGroup,
    this.selectedPeerId,
    this.selectedGroupId,
  });

  @override
  State<ConversationsPage> createState() => _ConversationsPageState();
}

class _ConversationsPageState extends State<ConversationsPage> {
  Future<void> _createGroup() async {
    final groupId = await Navigator.of(context).push<int>(
      MaterialPageRoute(
        builder: (_) => CreateGroupPage(state: widget.state),
      ),
    );
    if (groupId != null && mounted) widget.onOpenGroup(groupId);
  }

  void _openSearch() {
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => SearchPage(
          state: widget.state,
          onOpenChat: (peerId, {highlightMessageId}) {
            Navigator.of(context).pop();
            widget.onOpenChat(peerId, highlightMessageId: highlightMessageId);
          },
          onOpenGroup: (groupId, {highlightMessageId}) {
            Navigator.of(context).pop();
            widget.onOpenGroup(groupId, highlightMessageId: highlightMessageId);
          },
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.state,
      builder: (context, _) {
        final list = widget.state.conversationItems;
        return Column(
          children: [
            _searchBar(),
            Expanded(
              child: list.isEmpty
                  ? const EmptyState(
                      icon: Icons.chat_bubble_outline,
                      title: '暂无会话',
                      subtitle: '去「联系人」里找人聊聊，或点右上角发起群聊',
                    )
                  : RefreshIndicator(
                      onRefresh: widget.state.refreshAll,
                      child: ListView.separated(
                        itemCount: list.length,
                        separatorBuilder: (_, _) => const Divider(
                          indent: 78,
                          height: 0.7,
                          thickness: 0.7,
                        ),
                        itemBuilder: (_, i) => list[i].isGroup
                            ? _groupRow(list[i].group!)
                            : _userRow(list[i].userSummary!),
                      ),
                    ),
            ),
          ],
        );
      },
    );
  }

  Widget _searchBar() {
    return Padding(
      padding: const EdgeInsets.fromLTRB(14, 10, 8, 8),
      child: Row(
        children: [
          Expanded(
            child: Material(
              color: Colors.white,
              borderRadius: BorderRadius.circular(10),
              child: InkWell(
                borderRadius: BorderRadius.circular(10),
                onTap: _openSearch,
                child: const Padding(
                  padding: EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                  child: Row(
                    children: [
                      Icon(Icons.search, size: 20, color: TmColors.muted),
                      SizedBox(width: 8),
                      Text(
                        '搜索消息、联系人、群聊',
                        style: TextStyle(fontSize: 14, color: TmColors.muted),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
          IconButton(
            icon: const Icon(Icons.add_circle_outline),
            tooltip: '发起群聊',
            onPressed: _createGroup,
          ),
        ],
      ),
    );
  }

  Widget _unreadBadge(int unread, {required bool muted}) {
    if (unread <= 0) return const SizedBox.shrink();
    return Positioned(
      right: -6,
      top: -6,
      child: Container(
        constraints: BoxConstraints(
          minWidth: muted ? 11 : 19,
          minHeight: muted ? 11 : 19,
        ),
        padding: muted
            ? EdgeInsets.zero
            : const EdgeInsets.symmetric(horizontal: 5),
        decoration: BoxDecoration(
          color: muted ? TmColors.muted : TmColors.danger,
          borderRadius: BorderRadius.circular(10),
        ),
        alignment: Alignment.center,
        child: muted
            ? null
            : Text(
                unread > 99 ? '99+' : '$unread',
                style: const TextStyle(
                  color: Colors.white,
                  fontSize: 11.5,
                  fontWeight: FontWeight.w600,
                ),
              ),
      ),
    );
  }

  String _previewText(LastMessage? last, {required bool isGroup}) {
    if (last == null) return isGroup ? '群聊已创建，来说点什么吧' : '';
    if (last.recalled) {
      if (last.mine) return '你撤回了一条消息';
      if (isGroup) {
        final name = last.senderNickname;
        return name == null || name.isEmpty ? '有人撤回了一条消息' : '$name撤回了一条消息';
      }
      return '对方撤回了一条消息';
    }
    if (last.mine) return '我：${last.preview}';
    if (isGroup) {
      final name = last.senderNickname;
      if (name != null && name.isNotEmpty) return '$name：${last.preview}';
    }
    return last.preview;
  }

  Widget _rowShell({
    required bool selected,
    required VoidCallback onTap,
    required Widget avatar,
    required String title,
    required Widget? titleSuffix,
    required String preview,
    required bool previewAccent,
    required DateTime? time,
    required bool muted,
  }) {
    return Material(
      color: selected ? const Color(0xFFE8EAED) : Colors.white,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
          child: Row(
            children: [
              avatar,
              const SizedBox(width: 13),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Flexible(
                          child: Text(
                            title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 16,
                              fontWeight: FontWeight.w500,
                            ),
                          ),
                        ),
                        if (titleSuffix != null) ...[
                          const SizedBox(width: 6),
                          titleSuffix,
                        ],
                        const Spacer(),
                        Text(
                          formatListTime(time),
                          style: const TextStyle(
                            fontSize: 12,
                            color: TmColors.muted,
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 3),
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            preview,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 13.5,
                              color: previewAccent
                                  ? TmColors.greenDark
                                  : TmColors.muted,
                            ),
                          ),
                        ),
                        if (muted)
                          const Icon(
                            Icons.notifications_off_outlined,
                            size: 15,
                            color: TmColors.muted,
                          ),
                      ],
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _userRow(UserSummary s) {
    final state = widget.state;
    final typing = state.isTyping(s.user.id);
    return _rowShell(
      selected: widget.selectedPeerId == s.user.id,
      onTap: () => widget.onOpenChat(s.user.id),
      avatar: Stack(
        clipBehavior: Clip.none,
        children: [
          TmAvatar(
            user: s.user,
            size: 50,
            imageUrl: state.mediaUrl(s.user.avatar),
            headers: state.mediaHeaders,
            showOnlineDot: true,
          ),
          _unreadBadge(s.unread, muted: false),
        ],
      ),
      title: s.user.displayName,
      titleSuffix: null,
      preview: typing
          ? '对方正在输入…'
          : _previewText(s.lastMessage, isGroup: false),
      previewAccent: typing,
      time: s.lastMessage?.createdAt,
      muted: false,
    );
  }

  Widget _groupRow(Group g) {
    final state = widget.state;
    return _rowShell(
      selected: widget.selectedGroupId == g.id,
      onTap: () => widget.onOpenGroup(g.id),
      avatar: Stack(
        clipBehavior: Clip.none,
        children: [
          TmGroupAvatar(
            group: g,
            size: 50,
            imageUrl: state.mediaUrl(g.avatar),
            headers: state.mediaHeaders,
          ),
          _unreadBadge(g.unread, muted: g.muted),
        ],
      ),
      title: g.name,
      titleSuffix: g.memberCount > 0
          ? Text(
              '（${g.memberCount}）',
              style: const TextStyle(fontSize: 13, color: TmColors.muted),
            )
          : null,
      preview: _previewText(g.lastMessage, isGroup: true),
      previewAccent: false,
      time: g.lastMessage?.createdAt ?? g.createdAt,
      muted: g.muted,
    );
  }
}

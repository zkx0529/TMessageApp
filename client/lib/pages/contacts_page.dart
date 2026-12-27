import 'package:material_ui/material_ui.dart';

import '../app_theme.dart';
import '../models/models.dart';
import '../services/app_state.dart';
import '../widgets/common.dart';
import 'create_group_page.dart';

/// 联系人列表：服务器上的全部用户，在线状态优先排序。
class ContactsPage extends StatefulWidget {
  final AppState state;
  final int? selectedPeerId;
  final void Function(int peerId) onOpenChat;
  final void Function(int groupId)? onOpenGroup;
  const ContactsPage({
    super.key,
    required this.state,
    required this.onOpenChat,
    this.onOpenGroup,
    this.selectedPeerId,
  });

  @override
  State<ContactsPage> createState() => _ContactsPageState();
}

class _ContactsPageState extends State<ContactsPage> {
  String _keyword = '';

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.state,
      builder: (context, _) {
        var list = widget.state.contacts;
        if (_keyword.isNotEmpty) {
          list = list
              .where(
                (u) =>
                    u.user.displayName.contains(_keyword) ||
                    u.user.username.contains(_keyword),
              )
              .toList();
        }
        final onlineCount = list.where((u) => u.user.online).length;
        return Column(
          children: [
            Material(
              color: Colors.white,
              child: InkWell(
                onTap: () async {
                  final groupId = await Navigator.of(context).push<int>(
                    MaterialPageRoute(
                      builder: (_) => CreateGroupPage(state: widget.state),
                    ),
                  );
                  if (groupId != null && context.mounted) {
                    widget.onOpenGroup?.call(groupId);
                  }
                },
                child: const Padding(
                  padding: EdgeInsets.symmetric(horizontal: 14, vertical: 11),
                  child: Row(
                    children: [
                      CircleAvatar(
                        radius: 23,
                        backgroundColor: TmColors.greenSoft,
                        child: Icon(
                          Icons.group_add_outlined,
                          color: TmColors.greenDark,
                        ),
                      ),
                      SizedBox(width: 13),
                      Text(
                        '发起群聊',
                        style: TextStyle(
                          fontSize: 15.5,
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
            const Divider(indent: 78, height: 0.7, thickness: 0.7),
            Padding(
              padding: const EdgeInsets.fromLTRB(14, 10, 14, 8),
              child: TextField(
                onChanged: (v) => setState(() => _keyword = v.trim()),
                decoration: InputDecoration(
                  hintText: '搜索联系人',
                  prefixIcon: const Icon(Icons.search, size: 20),
                  filled: true,
                  fillColor: Colors.white,
                  isDense: true,
                  contentPadding: const EdgeInsets.symmetric(vertical: 9),
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(10),
                    borderSide: BorderSide.none,
                  ),
                  enabledBorder: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(10),
                    borderSide: BorderSide.none,
                  ),
                  focusedBorder: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(10),
                    borderSide: BorderSide.none,
                  ),
                ),
              ),
            ),
            if (list.isNotEmpty)
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 2, 16, 8),
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: Text(
                    '共 ${list.length} 人 · $onlineCount 人在线',
                    style: const TextStyle(
                      fontSize: 12.5,
                      color: TmColors.muted,
                    ),
                  ),
                ),
              ),
            Expanded(
              child: list.isEmpty
                  ? const EmptyState(
                      icon: Icons.people_outline,
                      title: '暂无其他用户',
                      subtitle: '邀请朋友注册到同一个服务器吧',
                    )
                  : RefreshIndicator(
                      onRefresh: widget.state.refreshUsers,
                      child: ListView.separated(
                        itemCount: list.length,
                        separatorBuilder: (_, _) => const Divider(
                          indent: 78,
                          height: 0.7,
                          thickness: 0.7,
                        ),
                        itemBuilder: (_, i) => _row(list[i]),
                      ),
                    ),
            ),
          ],
        );
      },
    );
  }

  Widget _row(UserSummary s) {
    final state = widget.state;
    final u = s.user;
    return Material(
      color: widget.selectedPeerId == u.id
          ? const Color(0xFFE8EAED)
          : Colors.white,
      child: InkWell(
        onTap: () => widget.onOpenChat(u.id),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          child: Row(
            children: [
              TmAvatar(
                user: u,
                size: 46,
                imageUrl: state.mediaUrl(u.avatar),
                headers: state.mediaHeaders,
                showOnlineDot: true,
              ),
              const SizedBox(width: 13),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      u.displayName,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 15.5,
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      u.signature.isNotEmpty ? u.signature : '@${u.username}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 13,
                        color: TmColors.muted,
                      ),
                    ),
                  ],
                ),
              ),
              Text(
                u.online ? '在线' : formatLastSeen(u.lastSeen),
                style: TextStyle(
                  fontSize: 12.5,
                  color: u.online ? TmColors.greenDark : TmColors.muted,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

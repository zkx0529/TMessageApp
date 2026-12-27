import 'package:material_ui/material_ui.dart';

import '../api/api_client.dart';
import '../app_theme.dart';
import '../models/models.dart';
import '../services/app_state.dart';
import '../widgets/common.dart';
import 'member_picker_page.dart';

/// 群设置：成员 / 加人 / 踢人 / 改名 / 公告 / 免打扰 / 转让 / 退群 / 解散。
/// 群主专属操作（改名、公告、踢人、转让、解散）非群主不显示。
/// 退群或解散成功后 pop 回 'left'，聊天页据此关闭自己。
class GroupSettingsPage extends StatefulWidget {
  final AppState state;
  final int groupId;
  const GroupSettingsPage({
    super.key,
    required this.state,
    required this.groupId,
  });

  @override
  State<GroupSettingsPage> createState() => _GroupSettingsPageState();
}

class _GroupSettingsPageState extends State<GroupSettingsPage> {
  bool _loading = true;
  bool _busy = false;

  AppState get state => widget.state;
  Group? get group => state.groupOf(widget.groupId);
  bool get _isOwner => group?.isOwner(state.me?.id) ?? false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final detail = await state.api!.group(widget.groupId);
      state.upsertGroup(detail);
    } catch (_) {
      // 拉不到详情就用本地摘要展示
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _run(Future<void> Function() action, String failPrefix) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await action();
    } on ApiException catch (e) {
      if (mounted) showToast(context, '$failPrefix：${e.message}');
    } catch (e) {
      if (mounted) showToast(context, '$failPrefix：$e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<String?> _editText({
    required String title,
    required String initial,
    required String hint,
    int maxLength = 30,
    int maxLines = 1,
  }) {
    final controller = TextEditingController(text: initial);
    return showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(title),
        content: TextField(
          controller: controller,
          autofocus: true,
          maxLength: maxLength,
          maxLines: maxLines,
          decoration: InputDecoration(hintText: hint, counterText: ''),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext),
            child: const Text('取消'),
          ),
          FilledButton(
            onPressed: () =>
                Navigator.pop(dialogContext, controller.text.trim()),
            style: FilledButton.styleFrom(minimumSize: const Size(88, 44)),
            child: const Text('保存'),
          ),
        ],
      ),
    );
  }

  Future<bool> _confirm({
    required String title,
    required String content,
    required String actionLabel,
  }) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(title),
        content: Text(content),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: const Text('取消'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, true),
            style: FilledButton.styleFrom(
              minimumSize: const Size(88, 44),
              backgroundColor: TmColors.danger,
            ),
            child: Text(actionLabel),
          ),
        ],
      ),
    );
    return ok == true;
  }

  Future<void> _rename() async {
    final g = group;
    if (g == null) return;
    final name = await _editText(
      title: '修改群名称',
      initial: g.name,
      hint: '请输入群名称',
    );
    if (name == null || name.isEmpty || name == g.name) return;
    await _run(() async {
      final updated = await state.api!.updateGroup(g.id, name: name);
      state.upsertGroup(updated);
      if (mounted) showToast(context, '群名称已修改');
    }, '改名失败');
  }

  Future<void> _editAnnouncement() async {
    final g = group;
    if (g == null) return;
    final text = await _editText(
      title: '群公告',
      initial: g.announcement,
      hint: '请输入群公告（清空则删除公告）',
      maxLength: 500,
      maxLines: 5,
    );
    if (text == null || text == g.announcement) return;
    await _run(() async {
      final updated = await state.api!.updateGroup(
        g.id,
        announcement: text,
      );
      // 服务端若没回公告字段，本地先按输入值展示
      if (updated.announcement.isEmpty && text.isNotEmpty) {
        updated.announcement = text;
      }
      state.upsertGroup(updated);
      if (mounted) showToast(context, text.isEmpty ? '公告已删除' : '公告已发布');
    }, '公告保存失败');
  }

  Future<void> _addMembers() async {
    final g = group;
    if (g == null) return;
    final picked = await Navigator.of(context).push<List<int>>(
      MaterialPageRoute(
        builder: (_) => MemberPickerPage(
          state: state,
          title: '添加群成员',
          confirmLabel: '添加',
          excludeIds: g.members.map((m) => m.id).toSet(),
        ),
      ),
    );
    if (picked == null || picked.isEmpty) return;
    await _run(() async {
      final updated = await state.api!.addGroupMembers(g.id, picked);
      if (updated.members.isNotEmpty) {
        state.upsertGroup(updated);
      } else {
        await _load();
      }
      if (mounted) showToast(context, '已添加 ${picked.length} 人');
    }, '添加成员失败');
  }

  Future<void> _removeMember(GroupMember member) async {
    final g = group;
    if (g == null) return;
    final ok = await _confirm(
      title: '移出群聊？',
      content: '确定把「${member.displayName}」移出群聊吗？',
      actionLabel: '移出',
    );
    if (!ok) return;
    await _run(() async {
      await state.api!.removeGroupMember(g.id, member.id);
      g.members = g.members.where((m) => m.id != member.id).toList();
      if (g.memberCount > 0) g.memberCount -= 1;
      state.upsertGroup(g);
      if (mounted) showToast(context, '已移出「${member.displayName}」');
    }, '移出失败');
  }

  Future<void> _transfer() async {
    final g = group;
    if (g == null) return;
    final candidates = g.members.where((m) => m.id != state.me?.id).toList();
    if (candidates.isEmpty) {
      showToast(context, '群里没有其他成员，无法转让');
      return;
    }
    final target = await showModalBottomSheet<GroupMember>(
      context: context,
      builder: (sheetContext) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Padding(
              padding: EdgeInsets.fromLTRB(16, 16, 16, 8),
              child: Align(
                alignment: Alignment.centerLeft,
                child: Text(
                  '选择新群主',
                  style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600),
                ),
              ),
            ),
            Flexible(
              child: ListView.builder(
                shrinkWrap: true,
                itemCount: candidates.length,
                itemBuilder: (_, i) {
                  final m = candidates[i];
                  return ListTile(
                    leading: TmAvatar(
                      user: m.user,
                      size: 42,
                      imageUrl: state.mediaUrl(m.user.avatar),
                      headers: state.mediaHeaders,
                    ),
                    title: Text(m.displayName),
                    subtitle: Text('@${m.user.username}'),
                    onTap: () => Navigator.pop(sheetContext, m),
                  );
                },
              ),
            ),
          ],
        ),
      ),
    );
    if (target == null) return;
    final ok = await _confirm(
      title: '转让群主？',
      content: '转让后「${target.displayName}」成为新群主，你将变为普通成员。',
      actionLabel: '转让',
    );
    if (!ok) return;
    await _run(() async {
      final updated = await state.api!.transferGroup(g.id, target.id);
      if (updated.members.isNotEmpty || updated.ownerId > 0) {
        state.upsertGroup(updated);
      }
      await _load();
      if (mounted) showToast(context, '已转让给「${target.displayName}」');
    }, '转让失败');
  }

  Future<void> _toggleMuted(bool muted) async {
    final g = group;
    if (g == null) return;
    g.muted = muted;
    state.upsertGroup(g);
    try {
      await state.api!.setGroupMuted(g.id, muted);
    } on ApiException catch (e) {
      g.muted = !muted;
      state.upsertGroup(g);
      if (mounted) showToast(context, '设置失败：${e.message}');
    }
  }

  Future<void> _leave() async {
    final g = group;
    if (g == null) return;
    final ok = await _confirm(
      title: '退出群聊？',
      content: '退出后将不再接收「${g.name}」的消息。',
      actionLabel: '退出',
    );
    if (!ok) return;
    await _run(() async {
      await state.api!.leaveGroup(g.id);
      state.removeGroupLocal(g.id);
      if (mounted) Navigator.of(context).pop('left');
    }, '退群失败');
  }

  Future<void> _dissolve() async {
    final g = group;
    if (g == null) return;
    final ok = await _confirm(
      title: '解散群聊？',
      content: '解散后「${g.name}」将对所有成员消失，聊天记录无法恢复。',
      actionLabel: '解散',
    );
    if (!ok) return;
    await _run(() async {
      await state.api!.dissolveGroup(g.id);
      state.removeGroupLocal(g.id);
      if (mounted) Navigator.of(context).pop('left');
    }, '解散失败');
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('群设置')),
      body: ListenableBuilder(
        listenable: state,
        builder: (context, _) {
          final g = group;
          if (g == null) {
            return const EmptyState(
              icon: Icons.group_off_outlined,
              title: '群聊不存在',
              subtitle: '可能已被解散或你已被移出',
            );
          }
          return ListView(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
            children: [
              Center(
                child: Column(
                  children: [
                    TmGroupAvatar(
                      group: g,
                      size: 72,
                      imageUrl: state.mediaUrl(g.avatar),
                      headers: state.mediaHeaders,
                    ),
                    const SizedBox(height: 10),
                    Text(
                      g.name,
                      style: const TextStyle(
                        fontSize: 19,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      '${g.memberCount} 人${_isOwner ? ' · 你是群主' : ''}',
                      style: const TextStyle(
                        fontSize: 13,
                        color: TmColors.muted,
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 22),
              _sectionTitle('群成员（${g.memberCount}）'),
              if (_loading && g.members.isEmpty)
                const Padding(
                  padding: EdgeInsets.all(20),
                  child: Center(child: CircularProgressIndicator()),
                )
              else
                Container(
                  decoration: _cardDecoration(),
                  child: Column(
                    children: [
                      for (final m in g.members) _memberRow(g, m),
                      ListTile(
                        leading: const CircleAvatar(
                          radius: 21,
                          backgroundColor: TmColors.greenSoft,
                          child: Icon(
                            Icons.person_add_outlined,
                            color: TmColors.greenDark,
                            size: 21,
                          ),
                        ),
                        title: const Text('添加成员'),
                        onTap: _busy ? null : _addMembers,
                      ),
                    ],
                  ),
                ),
              const SizedBox(height: 18),
              _sectionTitle('群信息'),
              Container(
                decoration: _cardDecoration(),
                child: Column(
                  children: [
                    ListTile(
                      leading: const Icon(Icons.edit_outlined),
                      title: const Text('群名称'),
                      subtitle: Text(g.name),
                      trailing: _isOwner
                          ? const Icon(Icons.chevron_right)
                          : null,
                      onTap: _isOwner && !_busy ? _rename : null,
                    ),
                    const Divider(indent: 56, height: 0.7, thickness: 0.7),
                    ListTile(
                      leading: const Icon(Icons.campaign_outlined),
                      title: const Text('群公告'),
                      subtitle: Text(
                        g.announcement.isEmpty ? '暂无公告' : g.announcement,
                        maxLines: 3,
                        overflow: TextOverflow.ellipsis,
                      ),
                      trailing: _isOwner
                          ? const Icon(Icons.chevron_right)
                          : null,
                      onTap: _isOwner && !_busy ? _editAnnouncement : null,
                    ),
                    const Divider(indent: 56, height: 0.7, thickness: 0.7),
                    SwitchListTile(
                      secondary: const Icon(
                        Icons.notifications_off_outlined,
                      ),
                      title: const Text('消息免打扰'),
                      subtitle: const Text('开启后新消息不弹通知、不计角标'),
                      value: g.muted,
                      onChanged: _busy ? null : _toggleMuted,
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 18),
              Container(
                decoration: _cardDecoration(),
                child: Column(
                  children: [
                    if (_isOwner) ...[
                      ListTile(
                        leading: const Icon(Icons.swap_horiz_outlined),
                        title: const Text('转让群主'),
                        trailing: const Icon(Icons.chevron_right),
                        onTap: _busy ? null : _transfer,
                      ),
                      const Divider(indent: 56, height: 0.7, thickness: 0.7),
                      ListTile(
                        leading: const Icon(
                          Icons.delete_forever_outlined,
                          color: TmColors.danger,
                        ),
                        title: const Text(
                          '解散群聊',
                          style: TextStyle(color: TmColors.danger),
                        ),
                        onTap: _busy ? null : _dissolve,
                      ),
                      const Divider(indent: 56, height: 0.7, thickness: 0.7),
                    ],
                    ListTile(
                      leading: const Icon(
                        Icons.logout_outlined,
                        color: TmColors.danger,
                      ),
                      title: const Text(
                        '退出群聊',
                        style: TextStyle(color: TmColors.danger),
                      ),
                      onTap: _busy ? null : _leave,
                    ),
                  ],
                ),
              ),
              if (_busy)
                const Padding(
                  padding: EdgeInsets.only(top: 18),
                  child: Center(child: CircularProgressIndicator()),
                ),
            ],
          );
        },
      ),
    );
  }

  BoxDecoration _cardDecoration() => BoxDecoration(
    color: Colors.white,
    borderRadius: BorderRadius.circular(14),
  );

  Widget _sectionTitle(String text) => Padding(
    padding: const EdgeInsets.only(left: 2, bottom: 8),
    child: Text(
      text,
      style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
    ),
  );

  Widget _memberRow(Group g, GroupMember m) {
    final isMe = m.id == state.me?.id;
    final canRemove = _isOwner && !isMe && !m.isOwner;
    return ListTile(
      leading: TmAvatar(
        user: m.user,
        size: 42,
        imageUrl: state.mediaUrl(m.user.avatar),
        headers: state.mediaHeaders,
        showOnlineDot: true,
      ),
      title: Row(
        children: [
          Flexible(
            child: Text(
              m.displayName,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
            ),
          ),
          if (m.isOwner) ...[
            const SizedBox(width: 7),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
              decoration: BoxDecoration(
                color: const Color(0xFFFFF1D6),
                borderRadius: BorderRadius.circular(6),
              ),
              child: const Text(
                '群主',
                style: TextStyle(fontSize: 11, color: Color(0xFF9A6B00)),
              ),
            ),
          ],
          if (isMe) ...[
            const SizedBox(width: 7),
            const Text(
              '我',
              style: TextStyle(fontSize: 12, color: TmColors.muted),
            ),
          ],
        ],
      ),
      subtitle: Text('@${m.user.username}'),
      trailing: canRemove
          ? IconButton(
              icon: const Icon(
                Icons.remove_circle_outline,
                color: TmColors.danger,
              ),
              tooltip: '移出群聊',
              onPressed: _busy ? null : () => _removeMember(m),
            )
          : null,
    );
  }
}

import 'package:material_ui/material_ui.dart';

import '../api/api_client.dart';
import '../app_theme.dart';
import '../services/app_state.dart';
import '../widgets/common.dart';
import 'member_picker_page.dart';

/// 发起群聊：选成员 + 群名（群名可空，自动用成员昵称拼）。
/// 成功后 pop 回新群 groupId，调用方负责打开群聊。
class CreateGroupPage extends StatefulWidget {
  final AppState state;
  const CreateGroupPage({super.key, required this.state});

  @override
  State<CreateGroupPage> createState() => _CreateGroupPageState();
}

class _CreateGroupPageState extends State<CreateGroupPage> {
  final _nameController = TextEditingController();
  final Set<int> _memberIds = {};
  bool _busy = false;

  @override
  void dispose() {
    _nameController.dispose();
    super.dispose();
  }

  String get _autoName {
    final names = <String>[
      if (widget.state.me != null) widget.state.me!.displayName,
      for (final id in _memberIds)
        widget.state.summaryOf(id)?.user.displayName ?? '',
    ].where((n) => n.isNotEmpty).take(4).join('、');
    return names.isEmpty ? '群聊' : names;
  }

  Future<void> _pickMembers() async {
    final picked = await Navigator.of(context).push<List<int>>(
      MaterialPageRoute(
        builder: (_) => MemberPickerPage(
          state: widget.state,
          title: '选择群成员',
          confirmLabel: '完成',
        ),
      ),
    );
    if (picked != null && mounted) {
      setState(() {
        _memberIds
          ..clear()
          ..addAll(picked);
      });
    }
  }

  Future<void> _create() async {
    if (_busy) return;
    if (_memberIds.isEmpty) {
      showToast(context, '请先选择群成员');
      return;
    }
    setState(() => _busy = true);
    try {
      final name = _nameController.text.trim().isEmpty
          ? _autoName
          : _nameController.text.trim();
      final group = await widget.state.api!.createGroup(
        name: name,
        memberIds: _memberIds.toList(),
      );
      widget.state.upsertGroup(group);
      if (mounted) Navigator.of(context).pop(group.id);
    } on ApiException catch (e) {
      if (mounted) showToast(context, '建群失败：${e.message}');
    } catch (e) {
      if (mounted) showToast(context, '建群失败：$e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final state = widget.state;
    return Scaffold(
      appBar: AppBar(title: const Text('发起群聊')),
      body: ListenableBuilder(
        listenable: state,
        builder: (context, _) => ListView(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
          children: [
            const Text(
              '群名称',
              style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
            ),
            const SizedBox(height: 8),
            TextField(
              controller: _nameController,
              maxLength: 30,
              decoration: InputDecoration(
                hintText: '不填则用成员昵称自动生成',
                filled: true,
                fillColor: Colors.white,
                counterText: '',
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
            const SizedBox(height: 20),
            Row(
              children: [
                const Text(
                  '群成员',
                  style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
                ),
                const SizedBox(width: 8),
                Text(
                  _memberIds.isEmpty ? '还没选' : '已选 ${_memberIds.length} 人',
                  style: const TextStyle(fontSize: 13, color: TmColors.muted),
                ),
                const Spacer(),
                TextButton.icon(
                  onPressed: _busy ? null : _pickMembers,
                  icon: const Icon(Icons.person_add_outlined, size: 19),
                  label: const Text('选择成员'),
                ),
              ],
            ),
            const SizedBox(height: 6),
            if (_memberIds.isEmpty)
              Container(
                padding: const EdgeInsets.all(18),
                decoration: BoxDecoration(
                  color: Colors.white,
                  borderRadius: BorderRadius.circular(12),
                ),
                child: const Text(
                  '点「选择成员」从联系人里挑人，至少选 1 人（加上你就是群聊啦）。',
                  style: TextStyle(fontSize: 13.5, color: TmColors.muted),
                ),
              )
            else
              Container(
                decoration: BoxDecoration(
                  color: Colors.white,
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Column(
                  children: [
                    for (final id in _memberIds)
                      if (state.summaryOf(id) != null)
                        ListTile(
                          leading: TmAvatar(
                            user: state.summaryOf(id)!.user,
                            size: 42,
                            imageUrl: state.mediaUrl(
                              state.summaryOf(id)!.user.avatar,
                            ),
                            headers: state.mediaHeaders,
                          ),
                          title: Text(state.summaryOf(id)!.user.displayName),
                          subtitle: Text(
                            '@${state.summaryOf(id)!.user.username}',
                          ),
                          trailing: IconButton(
                            icon: const Icon(
                              Icons.remove_circle_outline,
                              color: TmColors.danger,
                            ),
                            tooltip: '移除',
                            onPressed: () =>
                                setState(() => _memberIds.remove(id)),
                          ),
                        ),
                  ],
                ),
              ),
            const SizedBox(height: 28),
            FilledButton(
              onPressed: _busy || _memberIds.isEmpty ? null : _create,
              child: _busy
                  ? const SizedBox(
                      width: 22,
                      height: 22,
                      child: CircularProgressIndicator(
                        strokeWidth: 2.5,
                        color: Colors.white,
                      ),
                    )
                  : const Text('创建群聊'),
            ),
          ],
        ),
      ),
    );
  }
}

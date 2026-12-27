import 'package:material_ui/material_ui.dart';
import 'package:image_picker/image_picker.dart';

import '../api/api_client.dart';
import '../app_theme.dart';
import '../services/app_state.dart';
import '../widgets/common.dart';
import 'server_setup_page.dart';

/// 设置：个人资料、通知、服务器、账号。
class SettingsPage extends StatefulWidget {
  final AppState state;
  const SettingsPage({super.key, required this.state});

  @override
  State<SettingsPage> createState() => _SettingsPageState();
}

class _SettingsPageState extends State<SettingsPage> {
  bool _busy = false;
  AppState get state => widget.state;

  Future<void> _run(Future<void> Function() action, String okText) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await action();
      if (mounted) showToast(context, okText);
    } on ApiException catch (e) {
      if (mounted) showToast(context, e.message);
    } catch (e) {
      if (mounted) showToast(context, '操作失败：$e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<String?> _promptText({
    required String title,
    required String label,
    String initial = '',
    int maxLength = 60,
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
          decoration: InputDecoration(labelText: label),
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

  Future<void> _changeAvatar() async {
    final picked = await ImagePicker().pickImage(source: ImageSource.gallery);
    if (picked == null) return;
    final bytes = await picked.readAsBytes();
    await _run(() async {
      final ext = picked.name.toLowerCase().split('.').last;
      final mime = switch (ext) {
        'png' => 'image/png',
        'gif' => 'image/gif',
        'webp' => 'image/webp',
        _ => 'image/jpeg',
      };
      final up = await state.api!.upload(
        bytes,
        fileName: picked.name,
        mime: mime,
      );
      await state.updateProfile({'avatar': up.url});
    }, '头像已更新');
  }

  Future<void> _changePassword() async {
    final oldC = TextEditingController();
    final newC = TextEditingController();
    final new2C = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('修改密码'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(
              controller: oldC,
              obscureText: true,
              decoration: const InputDecoration(labelText: '当前密码'),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: newC,
              obscureText: true,
              decoration: const InputDecoration(labelText: '新密码（至少 6 位）'),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: new2C,
              obscureText: true,
              decoration: const InputDecoration(labelText: '确认新密码'),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: const Text('取消'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, true),
            style: FilledButton.styleFrom(minimumSize: const Size(88, 44)),
            child: const Text('修改'),
          ),
        ],
      ),
    );
    if (ok != true) return;
    if (newC.text.length < 6) {
      if (mounted) showToast(context, '新密码至少 6 位');
      return;
    }
    if (newC.text != new2C.text) {
      if (mounted) showToast(context, '两次输入的新密码不一致');
      return;
    }
    await _run(
      () => state.updateProfile({
        'oldPassword': oldC.text,
        'newPassword': newC.text,
      }),
      '密码已修改',
    );
  }

  Future<void> _confirm({
    required String title,
    required String content,
    required String actionLabel,
    required Future<void> Function() action,
    bool danger = false,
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
              backgroundColor: danger
                  ? TmColors.danger
                  : Theme.of(context).colorScheme.primary,
            ),
            child: Text(actionLabel),
          ),
        ],
      ),
    );
    if (ok == true) await action();
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: state,
      builder: (context, _) {
        final me = state.me;
        if (me == null) return const SizedBox.shrink();
        return ListView(
          padding: const EdgeInsets.only(bottom: 32),
          children: [
            // 个人资料头
            Container(
              color: Colors.white,
              padding: const EdgeInsets.fromLTRB(20, 22, 20, 22),
              child: Row(
                children: [
                  TmAvatar(
                    user: me,
                    size: 64,
                    imageUrl: state.mediaUrl(me.avatar),
                    headers: state.mediaHeaders,
                  ),
                  const SizedBox(width: 16),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          me.displayName,
                          style: const TextStyle(
                            fontSize: 20,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        const SizedBox(height: 3),
                        Text(
                          '用户名：${me.username}',
                          style: const TextStyle(
                            fontSize: 13.5,
                            color: TmColors.text2,
                          ),
                        ),
                        const SizedBox(height: 3),
                        Row(
                          children: [
                            Text(
                              '角色：${me.roleLabel}'
                              '${me.status == 'active' ? '' : ' · 状态：${me.statusLabel}'}',
                              style: TextStyle(
                                fontSize: 13.5,
                                color: me.status == 'active'
                                    ? TmColors.text2
                                    : TmColors.danger,
                              ),
                            ),
                            if (me.isAdmin) ...[
                              const SizedBox(width: 8),
                              Container(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 7,
                                  vertical: 2,
                                ),
                                decoration: BoxDecoration(
                                  color:
                                      Theme.of(context).colorScheme.primary,
                                  borderRadius: BorderRadius.circular(8),
                                ),
                                child: Text(
                                  '管理员',
                                  style: TextStyle(
                                    color: tmOnPrimary(
                                      Theme.of(context).colorScheme.primary,
                                    ),
                                    fontSize: 11,
                                  ),
                                ),
                              ),
                            ],
                          ],
                        ),
                        if (me.signature.isNotEmpty) ...[
                          const SizedBox(height: 2),
                          Text(
                            me.signature,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 13.5,
                              color: TmColors.muted,
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                ],
              ),
            ),
            if (state.serverInfo?.hasAnnouncement ?? false)
              AnnouncementBanner(text: state.serverInfo!.announcement),
            _sectionTitle('个人资料'),
            _group([
              ListTile(
                leading: const Icon(Icons.photo_camera_outlined),
                title: const Text('更换头像'),
                trailing: const Icon(Icons.chevron_right),
                onTap: _busy ? null : _changeAvatar,
              ),
              if (me.avatar != null)
                ListTile(
                  leading: const Icon(Icons.hide_image_outlined),
                  title: const Text('移除头像'),
                  onTap: _busy
                      ? null
                      : () => _run(
                          () => state.updateProfile({'avatar': null}),
                          '头像已移除',
                        ),
                ),
              ListTile(
                leading: const Icon(Icons.badge_outlined),
                title: const Text('昵称'),
                subtitle: Text(me.nickname),
                trailing: const Icon(Icons.chevron_right),
                onTap: _busy
                    ? null
                    : () async {
                        final v = await _promptText(
                          title: '修改昵称',
                          label: '昵称',
                          initial: me.nickname,
                          maxLength: 30,
                        );
                        if (v != null && v.isNotEmpty) {
                          await _run(
                            () => state.updateProfile({'nickname': v}),
                            '昵称已更新',
                          );
                        }
                      },
              ),
              ListTile(
                leading: const Icon(Icons.edit_note_outlined),
                title: const Text('个性签名'),
                subtitle: Text(me.signature.isEmpty ? '未设置' : me.signature),
                trailing: const Icon(Icons.chevron_right),
                onTap: _busy
                    ? null
                    : () async {
                        final v = await _promptText(
                          title: '修改个性签名',
                          label: '个性签名',
                          initial: me.signature,
                          maxLength: 100,
                        );
                        if (v != null) {
                          await _run(
                            () => state.updateProfile({'signature': v}),
                            '签名已更新',
                          );
                        }
                      },
              ),
              ListTile(
                leading: const Icon(Icons.lock_outline),
                title: const Text('修改密码'),
                trailing: const Icon(Icons.chevron_right),
                onTap: _busy ? null : _changePassword,
              ),
            ]),
            _sectionTitle('通知'),
            _group([
              SwitchListTile(
                secondary: const Icon(Icons.notifications_outlined),
                title: const Text('新消息通知'),
                subtitle: const Text('App 存活时通过长连接即时提醒'),
                value: state.notifyEnabled,
                activeThumbColor: Theme.of(context).colorScheme.primary,
                onChanged: state.setNotifyEnabled,
              ),
              SwitchListTile(
                secondary: const Icon(Icons.preview_outlined),
                title: const Text('通知显示正文预览'),
                subtitle: const Text('默认关闭，只显示「发来一条新消息」'),
                value: state.notifyPreview,
                activeThumbColor: Theme.of(context).colorScheme.primary,
                onChanged: state.notifyEnabled ? state.setNotifyPreview : null,
              ),
            ]),
            _sectionTitle('服务器（地址簿，可保存多台）'),
            _group([
              for (final entry in state.servers)
                ListTile(
                  leading: Icon(
                    entry.baseUrl == state.serverBase
                        ? Icons.dns
                        : Icons.dns_outlined,
                    color: entry.baseUrl == state.serverBase
                        ? tmShiftLightness(
                            Theme.of(context).colorScheme.primary,
                            -0.06,
                          )
                        : null,
                  ),
                  title: Row(
                    children: [
                      Flexible(
                        child: Text(
                          entry.name,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                      if (entry.baseUrl == state.serverBase) ...[
                        const SizedBox(width: 8),
                        Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 7,
                            vertical: 2,
                          ),
                          decoration: BoxDecoration(
                            color: Theme.of(context).colorScheme.primary,
                            borderRadius: BorderRadius.circular(8),
                          ),
                          child: const Text(
                            '当前',
                            style: TextStyle(color: Colors.white, fontSize: 11),
                          ),
                        ),
                      ],
                    ],
                  ),
                  subtitle: Text(
                    '${entry.baseUrl}${entry.baseUrl == state.serverBase && (state.serverInfo?.version ?? '').isNotEmpty ? ' · v${state.serverInfo!.version}' : ''}',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  trailing: entry.baseUrl == state.serverBase
                      ? null
                      : IconButton(
                          icon: const Icon(
                            Icons.delete_outline,
                            color: TmColors.danger,
                          ),
                          tooltip: '删除这台服务器',
                          onPressed: () => _confirm(
                            title: '删除这台服务器？',
                            content: '将从地址簿移除「${entry.name}」，并删除它名下的登录状态。',
                            actionLabel: '删除',
                            danger: true,
                            action: () => state.removeServer(entry.baseUrl),
                          ),
                        ),
                  onTap: entry.baseUrl == state.serverBase
                      ? null
                      : () {
                          final navigator = Navigator.of(context);
                          _run(() async {
                            await state.switchToServer(entry);
                            navigator.popUntil((r) => r.isFirst);
                          }, '已切换服务器');
                        },
                ),
              ListTile(
                leading: const Icon(Icons.add_circle_outline),
                title: const Text('添加 / 切换服务器'),
                subtitle: const Text('每台服务器账号隔离，切换不串号'),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => Navigator.of(context).push(
                  MaterialPageRoute(
                    builder: (_) =>
                        ServerSetupPage(state: state, switching: true),
                  ),
                ),
              ),
              ListTile(
                leading: const Icon(
                  Icons.link_off_outlined,
                  color: TmColors.danger,
                ),
                title: const Text(
                  '清除当前服务器',
                  style: TextStyle(color: TmColors.danger),
                ),
                subtitle: const Text('从地址簿移除当前服务器并清除其登录状态'),
                onTap: () => _confirm(
                  title: '清除当前服务器？',
                  content: '将移除当前服务器及其登录状态，回到服务器地址簿。其他已保存服务器不受影响。',
                  actionLabel: '清除',
                  danger: true,
                  action: state.clearServer,
                ),
              ),
            ]),
            _sectionTitle('关于'),
            _group([
              ListTile(
                leading: const Icon(Icons.dns_outlined),
                title: Text(state.serverInfo?.serverName ?? 'TMessage 服务器'),
                subtitle: Text(
                  [
                    if ((state.serverInfo?.version ?? '').isNotEmpty)
                      '服务端 v${state.serverInfo!.version}',
                    if ((state.serverBase ?? '').isNotEmpty)
                      state.serverBase!,
                  ].join(' · '),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              const ListTile(
                leading: Icon(Icons.info_outline),
                title: Text('TMessage 客户端'),
                subtitle: Text('版本 1.0.0 · 原生客户端（Flutter）'),
              ),
              ListTile(
                leading: const Icon(Icons.cloud_outlined),
                title: const Text('离线推送'),
                subtitle: Text(state.pushStatusText),
              ),
            ]),
            const SizedBox(height: 26),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 20),
              child: OutlinedButton(
                onPressed: () => _confirm(
                  title: '退出登录？',
                  content: '退出后需要重新输入密码登录，服务器地址会保留。',
                  actionLabel: '退出登录',
                  danger: true,
                  action: state.logout,
                ),
                style: OutlinedButton.styleFrom(
                  minimumSize: const Size.fromHeight(52),
                  foregroundColor: TmColors.danger,
                  side: const BorderSide(color: TmColors.danger),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(26),
                  ),
                ),
                child: const Text(
                  '退出登录',
                  style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600),
                ),
              ),
            ),
          ],
        );
      },
    );
  }

  Widget _sectionTitle(String title) => Padding(
    padding: const EdgeInsets.fromLTRB(20, 22, 20, 8),
    child: Text(
      title,
      style: const TextStyle(
        fontSize: 13,
        color: TmColors.muted,
        fontWeight: FontWeight.w600,
      ),
    ),
  );

  Widget _group(List<Widget> children) {
    final tiles = <Widget>[];
    for (var i = 0; i < children.length; i++) {
      if (i > 0) tiles.add(const Divider(indent: 56));
      tiles.add(children[i]);
    }
    return Container(
      color: Colors.white,
      child: Column(children: tiles),
    );
  }
}

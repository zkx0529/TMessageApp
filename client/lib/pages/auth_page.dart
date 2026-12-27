import 'package:material_ui/material_ui.dart';

import '../api/api_client.dart';
import '../app_theme.dart';
import '../services/app_state.dart';
import '../widgets/common.dart';
import 'server_setup_page.dart';

/// 登录 / 注册。注册入口与邀请码输入框由 server-info 决定。
class AuthPage extends StatefulWidget {
  final AppState state;
  const AuthPage({super.key, required this.state});

  @override
  State<AuthPage> createState() => _AuthPageState();
}

class _AuthPageState extends State<AuthPage> {
  bool _registerMode = false;
  String? _appliedPendingInvite;
  bool _busy = false;
  String? _error;
  bool _obscure = true;

  final _username = TextEditingController();
  final _nickname = TextEditingController();
  final _password = TextEditingController();
  final _password2 = TextEditingController();
  final _invite = TextEditingController();

  @override
  void initState() {
    super.initState();
    // 扫码加入带过来的邀请码：预填并默认切到注册
    final pending = widget.state.pendingInviteCode;
    if (pending != null && pending.isNotEmpty) {
      _invite.text = pending;
      _registerMode = true;
    }
  }

  @override
  void dispose() {
    for (final c in [_username, _nickname, _password, _password2, _invite]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _submit() async {
    if (_busy) return;
    final username = _username.text.trim();
    final password = _password.text;
    String? err;
    if (username.isEmpty) err = '请输入用户名';
    if (err == null && password.isEmpty) err = '请输入密码';
    if (err == null && _registerMode) {
      if (_nickname.text.trim().isEmpty) err = '请输入昵称';
      if (err == null && password.length < 6) err = '密码至少 6 位';
      if (err == null && password != _password2.text) err = '两次输入的密码不一致';
      if (err == null &&
          (widget.state.serverInfo?.inviteRequired ?? false) &&
          _invite.text.trim().isEmpty) {
        err = '该服务器需要邀请码才能注册';
      }
    }
    if (err != null) {
      setState(() => _error = err);
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      if (_registerMode) {
        await widget.state.register(
          username: username,
          nickname: _nickname.text.trim(),
          password: password,
          inviteCode: _invite.text.trim(),
        );
      } else {
        await widget.state.login(username, password);
      }
      // 成功后状态机切到主界面，根页面自动接管
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } catch (e) {
      if (mounted) setState(() => _error = '操作失败：$e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    // 扫码加入可能发生在 AuthPage 已存在时（从「更换服务器」扫码回来），
    // initState 不会重跑，这里在 build 时同步一次预填。
    final pending = widget.state.pendingInviteCode;
    if (pending != null &&
        pending.isNotEmpty &&
        pending != _appliedPendingInvite) {
      _appliedPendingInvite = pending;
      _invite.text = pending;
      _registerMode = true;
    }
    final info = widget.state.serverInfo;
    final registrationOpen = info?.registrationOpen ?? true;
    final inviteRequired = info?.inviteRequired ?? false;
    if (!registrationOpen && _registerMode) _registerMode = false;

    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.symmetric(horizontal: 28, vertical: 24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Center(child: LogoMark(size: 64)),
                  const SizedBox(height: 18),
                  Text(
                    info?.serverName ?? 'TMessage',
                    textAlign: TextAlign.center,
                    style: const TextStyle(
                      fontSize: 24,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  const SizedBox(height: 6),
                  Text(
                    widget.state.serverBase ?? '',
                    textAlign: TextAlign.center,
                    style: const TextStyle(fontSize: 13, color: TmColors.muted),
                  ),
                  if (info?.hasAnnouncement ?? false) ...[
                    const SizedBox(height: 18),
                    AnnouncementBanner(text: info!.announcement, card: true),
                  ],
                  if (widget.state.startupError != null) ...[
                    const SizedBox(height: 14),
                    Text(
                      widget.state.startupError!,
                      textAlign: TextAlign.center,
                      style: const TextStyle(
                        fontSize: 13.5,
                        color: TmColors.danger,
                      ),
                    ),
                  ],
                  const SizedBox(height: 28),
                  if (registrationOpen)
                    SegmentedButton<bool>(
                      segments: const [
                        ButtonSegment(value: false, label: Text('登录')),
                        ButtonSegment(value: true, label: Text('注册')),
                      ],
                      selected: {_registerMode},
                      onSelectionChanged: (s) => setState(() {
                        _registerMode = s.first;
                        _error = null;
                      }),
                      style: SegmentedButton.styleFrom(
                        selectedBackgroundColor: tmSoftOf(
                          Theme.of(context).colorScheme.primary,
                        ),
                        selectedForegroundColor: tmShiftLightness(
                          Theme.of(context).colorScheme.primary,
                          -0.06,
                        ),
                      ),
                    )
                  else
                    const Text(
                      '该服务器已关闭注册，请使用已有账号登录。',
                      textAlign: TextAlign.center,
                      style: TextStyle(fontSize: 13.5, color: TmColors.text2),
                    ),
                  const SizedBox(height: 20),
                  TextField(
                    controller: _username,
                    autocorrect: false,
                    enableSuggestions: false,
                    textInputAction: TextInputAction.next,
                    decoration: const InputDecoration(
                      labelText: '用户名',
                      prefixIcon: Icon(Icons.person_outline),
                    ),
                  ),
                  if (_registerMode) ...[
                    const SizedBox(height: 14),
                    TextField(
                      controller: _nickname,
                      textInputAction: TextInputAction.next,
                      decoration: const InputDecoration(
                        labelText: '昵称',
                        prefixIcon: Icon(Icons.badge_outlined),
                      ),
                    ),
                  ],
                  const SizedBox(height: 14),
                  TextField(
                    controller: _password,
                    obscureText: _obscure,
                    textInputAction: _registerMode
                        ? TextInputAction.next
                        : TextInputAction.go,
                    onSubmitted: (_) {
                      if (!_registerMode) _submit();
                    },
                    decoration: InputDecoration(
                      labelText: '密码',
                      prefixIcon: const Icon(Icons.lock_outline),
                      suffixIcon: IconButton(
                        icon: Icon(
                          _obscure
                              ? Icons.visibility_outlined
                              : Icons.visibility_off_outlined,
                        ),
                        onPressed: () => setState(() => _obscure = !_obscure),
                      ),
                    ),
                  ),
                  if (_registerMode) ...[
                    const SizedBox(height: 14),
                    TextField(
                      controller: _password2,
                      obscureText: _obscure,
                      textInputAction: TextInputAction.next,
                      decoration: const InputDecoration(
                        labelText: '确认密码',
                        prefixIcon: Icon(Icons.lock_outline),
                      ),
                    ),
                    if (inviteRequired ||
                        (widget.state.pendingInviteCode?.isNotEmpty ??
                            false)) ...[
                      const SizedBox(height: 14),
                      TextField(
                        controller: _invite,
                        autocorrect: false,
                        enableSuggestions: false,
                        textInputAction: TextInputAction.go,
                        onSubmitted: (_) => _submit(),
                        decoration: const InputDecoration(
                          labelText: '邀请码',
                          prefixIcon: Icon(Icons.key_outlined),
                        ),
                      ),
                    ],
                  ],
                  if (_error != null) ...[
                    const SizedBox(height: 16),
                    Text(
                      _error!,
                      style: const TextStyle(
                        color: TmColors.danger,
                        fontSize: 13.5,
                      ),
                    ),
                  ],
                  const SizedBox(height: 24),
                  FilledButton(
                    onPressed: _busy ? null : _submit,
                    child: _busy
                        ? const SizedBox(
                            width: 22,
                            height: 22,
                            child: CircularProgressIndicator(
                              strokeWidth: 2.5,
                              color: Colors.white,
                            ),
                          )
                        : Text(_registerMode ? '注册并登录' : '登录'),
                  ),
                  const SizedBox(height: 12),
                  TextButton(
                    onPressed: _busy
                        ? null
                        : () => Navigator.of(context).push(
                            MaterialPageRoute(
                              builder: (_) => ServerSetupPage(
                                state: widget.state,
                                switching: true,
                              ),
                            ),
                          ),
                    child: const Text('更换服务器'),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

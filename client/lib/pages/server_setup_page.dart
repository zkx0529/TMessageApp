import 'package:material_ui/material_ui.dart';

import '../api/api_client.dart';
import '../app_theme.dart';
import '../models/models.dart';
import '../services/app_state.dart';
import '../services/join_uri.dart';
import '../widgets/common.dart';
import 'scan_page.dart';

/// 服务器地址簿 + 添加服务器。
/// 首次打开（无保存记录）只显示添加表单；有记录时列表在上、添加在下，
/// 点选切换（该服务器 token 仍有效则直达主界面，否则去登录页），
/// 每台服务器 token 按地址隔离，切换不串账号。
class ServerSetupPage extends StatefulWidget {
  final AppState state;

  /// 从设置/登录页进入时为 true（显示返回按钮）。
  final bool switching;
  const ServerSetupPage({
    super.key,
    required this.state,
    this.switching = false,
  });

  @override
  State<ServerSetupPage> createState() => _ServerSetupPageState();
}

class _ServerSetupPageState extends State<ServerSetupPage> {
  final _controller = TextEditingController();
  final _nameController = TextEditingController();
  bool _busy = false;
  String? _busyBase;
  String? _error;

  @override
  void dispose() {
    _controller.dispose();
    _nameController.dispose();
    super.dispose();
  }

  Future<void> _run(Future<ServerInfo> Function() action) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final info = await action();
      if (!mounted) return;
      if (widget.switching) {
        Navigator.of(context).popUntil((r) => r.isFirst);
      }
      showToast(context, '已连接「${info.serverName}」');
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } catch (e) {
      if (mounted) setState(() => _error = '连接失败：$e');
    } finally {
      if (mounted) {
        setState(() {
          _busy = false;
          _busyBase = null;
        });
      }
    }
  }

  /// 扫码加入：解析 tmessage://join，自动填地址 + 暂存邀请码并连接；
  /// 连接成功后注册页预填邀请码。取消扫码静默返回。
  Future<void> _scanJoin() async {
    final target = await Navigator.of(context).push<JoinTarget>(
      MaterialPageRoute(builder: (_) => const ScanPage()),
    );
    if (target == null || !mounted) return;
    _controller.text = target.server;
    widget.state.pendingInviteCode = target.inviteCode;
    showToast(
      context,
      target.inviteCode == null ? '已识别服务器地址，正在连接…' : '已识别服务器与邀请码，正在连接…',
    );
    await _connectNew(fromScan: true);
  }

  Future<void> _connectNew({bool fromScan = false}) {
    // 手动连接不带扫码邀请码，避免上次扫码残留串到别的服务器
    if (!fromScan) widget.state.pendingInviteCode = null;
    return _run(
      () => widget.state.connectServer(
        _controller.text,
        name: _nameController.text,
      ),
    );
  }

  Future<void> _switchTo(ServerEntry entry) {
    widget.state.pendingInviteCode = null;
    setState(() => _busyBase = entry.baseUrl);
    return _run(() => widget.state.switchToServer(entry));
  }

  Future<void> _delete(ServerEntry entry) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('删除这台服务器？'),
        content: Text(
          '将从地址簿移除「${entry.name}」（${entry.baseUrl}），'
          '并删除它名下的登录状态。其他服务器不受影响。',
        ),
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
            child: const Text('删除'),
          ),
        ],
      ),
    );
    if (ok == true) await widget.state.removeServer(entry.baseUrl);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Container(
        decoration: const BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [Color(0xFF082A20), Color(0xFF0B3D2E), Color(0xFF0E5940)],
          ),
        ),
        child: SafeArea(
          child: Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.symmetric(horizontal: 28, vertical: 24),
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 440),
                child: ListenableBuilder(
                  listenable: widget.state,
                  builder: (context, _) => Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (widget.switching)
                        Align(
                          alignment: Alignment.centerLeft,
                          child: IconButton(
                            onPressed: () => Navigator.of(context).maybePop(),
                            icon: const Icon(
                              Icons.arrow_back,
                              color: Colors.white,
                            ),
                          ),
                        ),
                      const SizedBox(height: 16),
                      const Align(
                        alignment: Alignment.centerLeft,
                        // 本页是连接前的选服页，固定默认品牌绿，
                        // 不随当前服务器主题色（底色也是写死的深绿）。
                        child: LogoMark(color: TmColors.green),
                      ),
                      const SizedBox(height: 24),
                      const Text(
                        'TMessage',
                        style: TextStyle(
                          color: Colors.white,
                          fontSize: 34,
                          fontWeight: FontWeight.w700,
                          letterSpacing: 0.5,
                        ),
                      ),
                      const SizedBox(height: 8),
                      const Text(
                        '连接你的 TMessage 服务器，开始聊天。\n服务器在你自己手里，消息只经过它；可以保存多台随时切换。',
                        style: TextStyle(
                          color: Color(0xFFBFE8D4),
                          fontSize: 14.5,
                          height: 1.55,
                        ),
                      ),
                      if (widget.state.servers.isNotEmpty) ...[
                        const SizedBox(height: 30),
                        const Text(
                          '已保存的服务器',
                          style: TextStyle(
                            color: Colors.white,
                            fontSize: 14,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                        const SizedBox(height: 10),
                        for (final entry in widget.state.servers)
                          _serverTile(entry),
                      ],
                      const SizedBox(height: 28),
                      Text(
                        widget.state.servers.isEmpty ? '服务器地址' : '添加服务器',
                        style: const TextStyle(
                          color: Colors.white,
                          fontSize: 14,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      const SizedBox(height: 10),
                      TextField(
                        controller: _controller,
                        keyboardType: TextInputType.url,
                        autocorrect: false,
                        enableSuggestions: false,
                        textInputAction: TextInputAction.next,
                        style: const TextStyle(fontSize: 16),
                        decoration: const InputDecoration(
                          hintText: '192.168.1.10:3000 或 chat.example.com',
                          prefixIcon: Icon(Icons.dns_outlined),
                        ),
                      ),
                      const SizedBox(height: 12),
                      TextField(
                        controller: _nameController,
                        textInputAction: TextInputAction.go,
                        onSubmitted: (_) => _connectNew(),
                        style: const TextStyle(fontSize: 16),
                        decoration: const InputDecoration(
                          hintText: '名称（可选，如：家里 / 公司）',
                          prefixIcon: Icon(Icons.label_outline),
                        ),
                      ),
                      const SizedBox(height: 10),
                      const Text(
                        '不用写 http://，会自动补上；局域网服务器填它的内网 IP 和端口即可。',
                        style: TextStyle(
                          color: Color(0xFF9FD8BC),
                          fontSize: 12.5,
                        ),
                      ),
                      if (_error != null) ...[
                        const SizedBox(height: 16),
                        Container(
                          padding: const EdgeInsets.all(14),
                          decoration: BoxDecoration(
                            color: const Color(0xFF5C1F22),
                            borderRadius: BorderRadius.circular(12),
                          ),
                          child: Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              const Icon(
                                Icons.error_outline,
                                color: Color(0xFFFFB3B8),
                                size: 20,
                              ),
                              const SizedBox(width: 10),
                              Expanded(
                                child: Text(
                                  _error!,
                                  style: const TextStyle(
                                    color: Color(0xFFFFD7DA),
                                    fontSize: 13.5,
                                    height: 1.45,
                                  ),
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                      if (scanSupported) ...[
                        const SizedBox(height: 24),
                        OutlinedButton.icon(
                          onPressed: _busy ? null : _scanJoin,
                          icon: const Icon(Icons.qr_code_scanner),
                          label: const Text('扫码加入'),
                          style: OutlinedButton.styleFrom(
                            foregroundColor: Colors.white,
                            side: const BorderSide(color: Colors.white70),
                            minimumSize: const Size.fromHeight(50),
                          ),
                        ),
                      ],
                      const SizedBox(height: 14),
                      FilledButton(
                        onPressed: _busy ? null : _connectNew,
                        style: FilledButton.styleFrom(
                          backgroundColor: Colors.white,
                          foregroundColor: const Color(0xFF0B3B2E),
                        ),
                        child: _busy && _busyBase == null
                            ? const SizedBox(
                                width: 22,
                                height: 22,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2.5,
                                  color: TmColors.greenDark,
                                ),
                              )
                            : Text(
                                widget.state.servers.isEmpty
                                    ? '连接服务器'
                                    : '添加并连接',
                              ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _serverTile(ServerEntry entry) {
    final isCurrent = entry.baseUrl == widget.state.serverBase;
    final busy = _busy && _busyBase == entry.baseUrl;
    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: isCurrent ? 0.22 : 0.12),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(
          color: isCurrent
              ? const Color(0xFF2ADB85)
              : Colors.white.withValues(alpha: 0.18),
          width: isCurrent ? 1.5 : 1,
        ),
      ),
      child: ListTile(
        onTap: _busy ? null : () => _switchTo(entry),
        leading: const Icon(Icons.dns_outlined, color: Colors.white),
        title: Row(
          children: [
            Flexible(
              child: Text(
                entry.name,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(
                  color: Colors.white,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
            if (isCurrent) ...[
              const SizedBox(width: 8),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                decoration: BoxDecoration(
                  color: TmColors.green,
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
          entry.baseUrl,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: const TextStyle(color: Color(0xFFBFE8D4), fontSize: 12.5),
        ),
        trailing: busy
            ? const SizedBox(
                width: 20,
                height: 20,
                child: CircularProgressIndicator(
                  strokeWidth: 2.5,
                  color: Colors.white,
                ),
              )
            : IconButton(
                icon: const Icon(
                  Icons.delete_outline,
                  color: Color(0xFFFFB3B8),
                ),
                tooltip: '删除这台服务器',
                onPressed: _busy ? null : () => _delete(entry),
              ),
      ),
    );
  }
}

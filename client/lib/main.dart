import 'package:material_ui/material_ui.dart';
import 'package:media_kit/media_kit.dart';

import 'app_theme.dart';
import 'pages/auth_page.dart';
import 'pages/home_page.dart';
import 'pages/server_setup_page.dart';
import 'services/app_state.dart';
import 'widgets/common.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  MediaKit.ensureInitialized(); // 视频播放（安卓/Windows/iOS 统一）
  runApp(const TMessageApp());
}

class TMessageApp extends StatefulWidget {
  const TMessageApp({super.key});

  @override
  State<TMessageApp> createState() => _TMessageAppState();
}

class _TMessageAppState extends State<TMessageApp> {
  final AppState _state = AppState();

  // 主题缓存：AppState 通知很频繁（输入中/在线状态等），
  // 只在主题色真正变化时重建 ThemeData，避免无谓的主题动画。
  String? _themeColorHex;
  ThemeData? _theme;

  ThemeData _themeFor(String? hex) {
    if (_theme == null || _themeColorHex != hex) {
      _themeColorHex = hex;
      _theme = buildTmTheme(primaryColor: parseThemeColor(hex));
    }
    return _theme!;
  }

  @override
  void initState() {
    super.initState();
    _state.bootstrap();
  }

  @override
  void dispose() {
    _state.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    // 监听全局状态：切换服务器后 serverInfo 变化，
    // 标题与主题色随当前服务器的品牌配置走。
    return ListenableBuilder(
      listenable: _state,
      builder: (context, _) {
        final info = _state.serverInfo;
        return MaterialApp(
          title: info?.serverName ?? 'TMessage',
          debugShowCheckedModeBanner: false,
          theme: _themeFor(info?.themeColor),
          home: switch (_state.phase) {
            AppPhase.loading => _SplashPage(serverName: info?.serverName),
            AppPhase.serverSetup => ServerSetupPage(state: _state),
            AppPhase.auth => AuthPage(state: _state),
            AppPhase.offline => _OfflinePage(state: _state),
            AppPhase.main => HomePage(state: _state),
          },
        );
      },
    );
  }
}

class _SplashPage extends StatelessWidget {
  final String? serverName;
  const _SplashPage({this.serverName});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const LogoMark(size: 72),
            const SizedBox(height: 22),
            Text(
              serverName ?? 'TMessage',
              style: const TextStyle(
                fontSize: 24,
                fontWeight: FontWeight.w700,
              ),
            ),
            const SizedBox(height: 18),
            const SizedBox(
              width: 24,
              height: 24,
              child: CircularProgressIndicator(strokeWidth: 2.5),
            ),
          ],
        ),
      ),
    );
  }
}

/// 有保存的服务器与登录状态，但启动时连不上：可重试或更换服务器。
class _OfflinePage extends StatelessWidget {
  final AppState state;
  const _OfflinePage({required this.state});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 32),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Center(child: LogoMark(size: 64)),
                  const SizedBox(height: 22),
                  const Text(
                    '连不上服务器',
                    textAlign: TextAlign.center,
                    style: TextStyle(fontSize: 21, fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 10),
                  Text(
                    state.startupError ?? '请检查网络与服务器状态',
                    textAlign: TextAlign.center,
                    style: const TextStyle(
                      fontSize: 14,
                      color: TmColors.text2,
                      height: 1.5,
                    ),
                  ),
                  const SizedBox(height: 6),
                  Text(
                    [
                      if (state.serverInfo != null)
                        state.serverInfo!.serverName,
                      if ((state.serverBase ?? '').isNotEmpty)
                        state.serverBase!,
                    ].join(' · '),
                    textAlign: TextAlign.center,
                    style: const TextStyle(fontSize: 13, color: TmColors.muted),
                  ),
                  const SizedBox(height: 28),
                  FilledButton(
                    onPressed: state.bootstrap,
                    child: const Text('重试连接'),
                  ),
                  const SizedBox(height: 10),
                  TextButton(
                    onPressed: () => Navigator.of(context).push(
                      MaterialPageRoute(
                        builder: (_) =>
                            ServerSetupPage(state: state, switching: true),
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

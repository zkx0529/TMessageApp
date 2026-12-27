import 'dart:async';
import 'dart:io';

import 'package:material_ui/material_ui.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import '../services/join_uri.dart';

/// 当前平台是否支持扫码。mobile_scanner 支持 Android/iOS/macOS，
/// 不支持 Windows/Linux——Windows 端隐藏扫码入口，只保留手动输入。
bool get scanSupported =>
    Platform.isAndroid || Platform.isIOS || Platform.isMacOS;

/// 扫码加入页：扫描 tmessage://join 二维码，成功 pop 回 [JoinTarget]。
/// 扫到非 TMessage 码时中文提示并继续扫；取消返回 null。
class ScanPage extends StatefulWidget {
  const ScanPage({super.key});

  @override
  State<ScanPage> createState() => _ScanPageState();
}

class _ScanPageState extends State<ScanPage> {
  final MobileScannerController _controller = MobileScannerController(
    detectionSpeed: DetectionSpeed.noDuplicates,
    formats: const [BarcodeFormat.qrCode],
  );
  bool _handled = false;
  String? _hint;
  DateTime _lastHintAt = DateTime.fromMillisecondsSinceEpoch(0);

  @override
  void dispose() {
    unawaited(_controller.dispose());
    super.dispose();
  }

  void _onDetect(BarcodeCapture capture) {
    if (_handled) return;
    for (final barcode in capture.barcodes) {
      final raw = barcode.rawValue;
      if (raw == null || raw.trim().isEmpty) continue;
      try {
        final target = parseJoinUri(raw);
        _handled = true;
        unawaited(_controller.stop());
        if (mounted) Navigator.of(context).pop(target);
        return;
      } on FormatException catch (e) {
        // 扫错码：提示但不退出，节流避免刷屏
        final now = DateTime.now();
        if (now.difference(_lastHintAt).inSeconds >= 2 && mounted) {
          _lastHintAt = now;
          setState(() => _hint = e.message);
        }
      }
    }
  }

  String _errorText(MobileScannerException error) {
    return switch (error.errorCode) {
      MobileScannerErrorCode.permissionDenied =>
        '没有相机权限，无法扫码。请到系统设置里允许 TMessage 使用相机，或返回手动输入服务器地址。',
      MobileScannerErrorCode.unsupported =>
        '这台设备不支持扫码，请返回手动输入服务器地址。',
      _ => '相机启动失败，请重试，或返回手动输入服务器地址。',
    };
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
        title: const Text('扫码加入'),
        actions: [
          IconButton(
            icon: const Icon(Icons.flashlight_on_outlined),
            tooltip: '手电筒',
            onPressed: () => unawaited(_controller.toggleTorch()),
          ),
        ],
      ),
      body: Stack(
        children: [
          MobileScanner(
            controller: _controller,
            onDetect: _onDetect,
            errorBuilder: (context, error) => Center(
              child: Padding(
                padding: const EdgeInsets.all(32),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Icon(
                      Icons.no_photography_outlined,
                      color: Colors.white70,
                      size: 52,
                    ),
                    const SizedBox(height: 16),
                    Text(
                      _errorText(error),
                      textAlign: TextAlign.center,
                      style: const TextStyle(
                        color: Colors.white,
                        fontSize: 15,
                        height: 1.5,
                      ),
                    ),
                    const SizedBox(height: 22),
                    FilledButton(
                      onPressed: () => Navigator.of(context).pop(),
                      child: const Text('返回手动输入'),
                    ),
                  ],
                ),
              ),
            ),
          ),
          // 取景框
          Center(
            child: Container(
              width: 250,
              height: 250,
              decoration: BoxDecoration(
                border: Border.all(
                  color: Theme.of(context).colorScheme.primary,
                  width: 2.5,
                ),
                borderRadius: BorderRadius.circular(18),
              ),
            ),
          ),
          Positioned(
            left: 24,
            right: 24,
            bottom: 56,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  _hint ?? '将服务器提供的加入二维码放入框内',
                  textAlign: TextAlign.center,
                  style: TextStyle(
                    color: _hint == null
                        ? Colors.white
                        : const Color(0xFFFFB3B8),
                    fontSize: 14.5,
                    height: 1.45,
                  ),
                ),
                const SizedBox(height: 14),
                TextButton(
                  onPressed: () => Navigator.of(context).pop(),
                  child: const Text(
                    '取消',
                    style: TextStyle(color: Colors.white, fontSize: 15),
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

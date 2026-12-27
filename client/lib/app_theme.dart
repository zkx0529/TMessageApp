import 'package:material_ui/material_ui.dart';

/// 沿用网页版视觉：微信式绿 #07C160、自己气泡 #95EC69、背景 #F2F3F5。
abstract final class TmColors {
  static const green = Color(0xFF07C160);
  static const greenDark = Color(0xFF06AD56);
  static const greenSoft = Color(0xFFE9F9F0);
  static const bg = Color(0xFFF2F3F5);
  static const panel = Colors.white;
  static const text = Color(0xFF16181A);
  static const text2 = Color(0xFF5A6068);
  static const muted = Color(0xFF9AA0A6);
  static const line = Color(0xFFECEDEF);
  static const danger = Color(0xFFE5484D);
  static const bubbleMe = Color(0xFF95EC69);
  static const appBar = Color(0xFFF7F7F7);
}

/// 解析服务端下发的主题色 `#RRGGBB`（也容忍不带 `#`）。
/// 解析失败 / 为空时回退默认绿，绝不因配置写错而崩。
Color parseThemeColor(String? hex) {
  if (hex == null) return TmColors.green;
  var s = hex.trim();
  if (s.startsWith('#')) s = s.substring(1);
  if (s.length != 6) return TmColors.green;
  final v = int.tryParse(s, radix: 16);
  if (v == null) return TmColors.green;
  return Color(0xFF000000 | v);
}

/// 在 HSL 空间调明度：[amount] > 0 变亮，< 0 变暗（±0~1）。
Color tmShiftLightness(Color color, double amount) {
  final hsl = HSLColor.fromColor(color);
  final l = (hsl.lightness + amount).clamp(0.0, 1.0);
  return hsl.withLightness(l).toColor();
}

/// 主色的浅底色（选中态 / 公告卡背景），与默认绿的 greenSoft 同思路。
Color tmSoftOf(Color color) =>
    Color.alphaBlend(color.withValues(alpha: 0.12), Colors.white);

/// 主色上的前景色：主色太亮（如黄色）时用深色字，保证可读。
Color tmOnPrimary(Color primary) =>
    primary.computeLuminance() > 0.55 ? const Color(0xFF16181A) : Colors.white;

/// [primaryColor] 为当前服务器的主题色（见 parseThemeColor）；
/// 不传时用默认绿。切换服务器后由根组件重建主题，整 App 主色随之变。
/// 取舍：在线圆点 / 输入中提示 / 自己气泡等语义色不随主题变，
/// 仍保持绿（见 TmColors），避免把「在线」染成红色之类误读。
ThemeData buildTmTheme({Color? primaryColor}) {
  final primary = primaryColor ?? TmColors.green;
  final primaryDark = tmShiftLightness(primary, -0.06);
  final primarySoft = tmSoftOf(primary);
  final onPrimary = tmOnPrimary(primary);
  final scheme =
      ColorScheme.fromSeed(
        seedColor: primary,
        brightness: Brightness.light,
      ).copyWith(
        primary: primary,
        onPrimary: onPrimary,
        surface: TmColors.panel,
        onSurface: TmColors.text,
        error: TmColors.danger,
      );
  return ThemeData(
    useMaterial3: true,
    colorScheme: scheme,
    scaffoldBackgroundColor: TmColors.bg,
    fontFamilyFallback: const [
      'Microsoft YaHei',
      'PingFang SC',
      'Hiragino Sans GB',
      'Noto Sans CJK SC',
      'sans-serif',
    ],
    appBarTheme: const AppBarTheme(
      backgroundColor: TmColors.appBar,
      foregroundColor: TmColors.text,
      elevation: 0,
      scrolledUnderElevation: 0.5,
      centerTitle: false,
      titleTextStyle: TextStyle(
        fontSize: 17,
        fontWeight: FontWeight.w600,
        color: TmColors.text,
      ),
    ),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: Colors.white,
      indicatorColor: primarySoft,
      labelTextStyle: WidgetStateProperty.resolveWith(
        (s) => TextStyle(
          fontSize: 12,
          color: s.contains(WidgetState.selected)
              ? primaryDark
              : TmColors.text2,
        ),
      ),
      iconTheme: WidgetStateProperty.resolveWith(
        (s) => IconThemeData(
          color: s.contains(WidgetState.selected)
              ? primaryDark
              : TmColors.text2,
        ),
      ),
    ),
    navigationRailTheme: NavigationRailThemeData(
      backgroundColor: const Color(0xFF2E3338),
      indicatorColor: const Color(0xFF3E454D),
      // 深色栏上把主色提亮一点，深色主题色也不至于看不见
      selectedIconTheme: IconThemeData(color: tmShiftLightness(primary, 0.12)),
      unselectedIconTheme: const IconThemeData(color: Color(0xFFB8BEC5)),
      selectedLabelTextStyle: const TextStyle(
        color: Colors.white,
        fontSize: 12,
      ),
      unselectedLabelTextStyle: const TextStyle(
        color: Color(0xFFB8BEC5),
        fontSize: 12,
      ),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        backgroundColor: primary,
        foregroundColor: onPrimary,
        minimumSize: const Size.fromHeight(52),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(26)),
        textStyle: const TextStyle(fontSize: 16.5, fontWeight: FontWeight.w600),
      ),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: Colors.white,
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(14),
        borderSide: const BorderSide(color: TmColors.line),
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(14),
        borderSide: const BorderSide(color: TmColors.line),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(14),
        borderSide: BorderSide(color: primary, width: 1.5),
      ),
      contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
    ),
    listTileTheme: const ListTileThemeData(
      tileColor: Colors.white,
      contentPadding: EdgeInsets.symmetric(horizontal: 16, vertical: 4),
    ),
    dividerTheme: const DividerThemeData(
      color: TmColors.line,
      thickness: 0.7,
      space: 0.7,
    ),
    switchTheme: SwitchThemeData(
      thumbColor: WidgetStateProperty.resolveWith(
        (s) => s.contains(WidgetState.selected) ? primary : null,
      ),
      trackColor: WidgetStateProperty.resolveWith(
        (s) => s.contains(WidgetState.selected) ? primarySoft : null,
      ),
    ),
    progressIndicatorTheme: ProgressIndicatorThemeData(
      color: primary,
      linearTrackColor: primarySoft,
    ),
    textSelectionTheme: TextSelectionThemeData(
      cursorColor: primary,
      selectionColor: primary.withValues(alpha: 0.28),
      selectionHandleColor: primary,
    ),
    snackBarTheme: const SnackBarThemeData(
      behavior: SnackBarBehavior.floating,
      backgroundColor: Color(0xFF2E3338),
    ),
  );
}

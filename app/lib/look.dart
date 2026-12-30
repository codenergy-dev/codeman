import 'dart:convert';

import 'package:material_ui/material_ui.dart';

import 'sentences.dart';

/// The colors of one mode of a theme.
@immutable
class Palette {
  const Palette({
    required this.background,
    required this.card,
    required this.field,
    required this.ink,
    required this.soft,
    required this.line,
    required this.accent,
    required this.onAccent,
    required this.problem,
  });

  /// Behind everything, and behind the current item of the menu.
  final Color background;

  /// The side menu, the boxes and the bar at the top of a page.
  final Color card;
  final Color field;
  final Color ink;

  /// Text that matters less.
  final Color soft;

  /// Borders that only divide: nothing is told by them alone.
  final Color line;
  final Color accent;
  final Color onAccent;
  final Color problem;
}

/// How the Integrations screen shows the setup.
enum SetupView { diagram, list }

enum ColorTheme {
  mesa(
    Words('Mesa', 'Mesa'),
    Words('Light pink, teal and claret', 'Rosa claro, verde-azulado e vinho'),
    light: Palette(
      background: Color(0xffffe3dc),
      card: Color(0xfffff6f3),
      field: Color(0xffffffff),
      ink: Color(0xff1a1817),
      soft: Color(0xff5d4f4a),
      line: Color(0xffe3b9ad),
      accent: Color(0xff0b6d76),
      onAccent: Color(0xffffffff),
      problem: Color(0xff990f3d),
    ),
    dark: Palette(
      background: Color(0xff1c1512),
      card: Color(0xff2a201c),
      field: Color(0xff382b26),
      ink: Color(0xfff7ebe6),
      soft: Color(0xffc9b5ad),
      line: Color(0xff51403a),
      accent: Color(0xff5cc4cd),
      onAccent: Color(0xff0c1a1c),
      problem: Color(0xffff8fae),
    ),
  ),
  neutral(
    Words('Neutral', 'Neutro'),
    Words(
      'Gray background, with the accents of Mesa',
      'Fundo cinza, com os acentos da Mesa',
    ),
    light: Palette(
      background: Color(0xfff1f1ee),
      card: Color(0xfffbfbfa),
      field: Color(0xffffffff),
      ink: Color(0xff1a1a1a),
      soft: Color(0xff555552),
      line: Color(0xffd3d3cd),
      accent: Color(0xff0b6d76),
      onAccent: Color(0xffffffff),
      problem: Color(0xff990f3d),
    ),
    dark: Palette(
      background: Color(0xff161616),
      card: Color(0xff212121),
      field: Color(0xff2c2c2c),
      ink: Color(0xfff1f1ef),
      soft: Color(0xffb9b9b4),
      line: Color(0xff444441),
      accent: Color(0xff5cc4cd),
      onAccent: Color(0xff0c1a1c),
      problem: Color(0xffff8fae),
    ),
  ),
  slate(
    Words('Slate', 'Ardósia'),
    Words('Blue gray, with navy blue', 'Azul-acinzentado, com azul-marinho'),
    light: Palette(
      background: Color(0xffe6ebf2),
      card: Color(0xfff7f9fc),
      field: Color(0xffffffff),
      ink: Color(0xff141b26),
      soft: Color(0xff4a5668),
      line: Color(0xffc3ccda),
      accent: Color(0xff1d4f91),
      onAccent: Color(0xffffffff),
      problem: Color(0xffa3262a),
    ),
    dark: Palette(
      background: Color(0xff12171f),
      card: Color(0xff1c232e),
      field: Color(0xff27303e),
      ink: Color(0xffeaf0f8),
      soft: Color(0xffaebacb),
      line: Color(0xff3b4759),
      accent: Color(0xff8db8f2),
      onAccent: Color(0xff0d1726),
      problem: Color(0xffff9a94),
    ),
  ),
  olive(
    Words('Olive', 'Oliva'),
    Words('Gray green, with brick', 'Verde-acinzentado, com tijolo'),
    light: Palette(
      background: Color(0xffe9ecdd),
      card: Color(0xfff8f9f2),
      field: Color(0xffffffff),
      ink: Color(0xff1b1e14),
      soft: Color(0xff53594a),
      line: Color(0xffcad0b7),
      accent: Color(0xff47611f),
      onAccent: Color(0xffffffff),
      problem: Color(0xff9c2f1b),
    ),
    dark: Palette(
      background: Color(0xff171912),
      card: Color(0xff22251b),
      field: Color(0xff2e3225),
      ink: Color(0xfff0f2e6),
      soft: Color(0xffb9bfa8),
      line: Color(0xff464b38),
      accent: Color(0xffb4cf7e),
      onAccent: Color(0xff1a2009),
      problem: Color(0xffff9d85),
    ),
  ),
  blueOrange(
    Words('Blue and orange', 'Azul e laranja'),
    Words(
      'Colors that are easier to tell apart for who is color-blind',
      'Cores mais fáceis de separar para quem tem daltonismo',
    ),
    light: Palette(
      background: Color(0xffeef2f7),
      card: Color(0xffffffff),
      field: Color(0xffffffff),
      ink: Color(0xff10151c),
      soft: Color(0xff4b5563),
      line: Color(0xffcbd3dd),
      accent: Color(0xff0b5cad),
      onAccent: Color(0xffffffff),
      problem: Color(0xffa84300),
    ),
    dark: Palette(
      background: Color(0xff10141a),
      card: Color(0xff1a2029),
      field: Color(0xff252d39),
      ink: Color(0xffeef3f9),
      soft: Color(0xffb0bccb),
      line: Color(0xff3a4554),
      accent: Color(0xff7cbcff),
      onAccent: Color(0xff081523),
      problem: Color(0xffffa45c),
    ),
  ),
  highContrast(
    Words('High contrast', 'Alto contraste'),
    Words(
      'Black and white, with strong borders',
      'Preto e branco, com bordas fortes',
    ),
    light: Palette(
      background: Color(0xffffffff),
      card: Color(0xffffffff),
      field: Color(0xffffffff),
      ink: Color(0xff000000),
      soft: Color(0xff2b2b2b),
      line: Color(0xff000000),
      accent: Color(0xff003d99),
      onAccent: Color(0xffffffff),
      problem: Color(0xffa30000),
    ),
    dark: Palette(
      background: Color(0xff000000),
      card: Color(0xff000000),
      field: Color(0xff000000),
      ink: Color(0xffffffff),
      soft: Color(0xffe0e0e0),
      line: Color(0xffffffff),
      accent: Color(0xff7fd4ff),
      onAccent: Color(0xff000000),
      problem: Color(0xffff9f9f),
    ),
  );

  const ColorTheme(
    this.title,
    this.about, {
    required this.light,
    required this.dark,
  });

  final Words title;
  final Words about;
  final Palette light;
  final Palette dark;

  Palette of(Brightness brightness) =>
      brightness == Brightness.dark ? dark : light;
}

/// How the app looks and speaks, as the person chose. It is kept in the app's container, and has
/// nothing else.
@immutable
class Look {
  const Look({
    this.theme = ColorTheme.mesa,
    this.mode = ThemeMode.system,
    this.language,
    this.textPercent = 100,
    this.view,
  });

  /// Reads what was kept. Each part that is not one is left as it is at first.
  factory Look.read(String? kept) {
    const first = Look();
    Object? value;
    try {
      value = jsonDecode(kept ?? '');
    } on FormatException {
      // Nothing was kept, or it is not what the app writes.
    }
    if (value is! Map<String, Object?>) return first;
    final percent = value['text'];
    return Look(
      theme: ColorTheme.values.asNameMap()[value['theme']] ?? first.theme,
      mode: ThemeMode.values.asNameMap()[value['mode']] ?? first.mode,
      language: Language.values.asNameMap()[value['language']],
      textPercent: percent is int && textPercents.contains(percent)
          ? percent
          : first.textPercent,
      view: SetupView.values.asNameMap()[value['view']],
    );
  }

  static const textPercents = [100, 120, 140];

  final ColorTheme theme;
  final ThemeMode mode;

  /// Null follows the system.
  final Language? language;
  final int textPercent;

  /// Null is the one that fits the window.
  final SetupView? view;

  String get text => jsonEncode({
    'theme': theme.name,
    'mode': mode.name,
    'language': ?language?.name,
    'text': textPercent,
    'view': ?view?.name,
  });

  Look copyWith({
    ColorTheme? theme,
    ThemeMode? mode,
    int? textPercent,
    SetupView? view,
  }) => Look(
    theme: theme ?? this.theme,
    mode: mode ?? this.mode,
    language: language,
    textPercent: textPercent ?? this.textPercent,
    view: view ?? this.view,
  );

  Look withLanguage(Language? language) => Look(
    theme: theme,
    mode: mode,
    language: language,
    textPercent: textPercent,
    view: view,
  );
}

/// How much of a button's text color covers it while it is pressed. More takes away its contrast.
const pressedAlpha = 0.12;

const corner = Radius.circular(4);
const corners = BorderRadius.all(corner);

/// A border with a ring around it, apart from it, for what has the keyboard's focus.
class RingBorder extends RoundedRectangleBorder {
  const RingBorder({required this.ring, super.side})
    : super(borderRadius: corners);

  final Color ring;

  @override
  RingBorder copyWith({BorderSide? side, BorderRadiusGeometry? borderRadius}) =>
      RingBorder(ring: ring, side: side ?? this.side);

  @override
  void paint(Canvas canvas, Rect rect, {TextDirection? textDirection}) {
    super.paint(canvas, rect, textDirection: textDirection);
    canvas.drawRRect(
      RRect.fromRectAndRadius(rect.inflate(3.5), const Radius.circular(7)),
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 3
        ..color = ring,
    );
  }
}

/// The app's look in Material's terms.
ThemeData themeOf(Palette palette, Brightness brightness) {
  final Palette(:ink, :soft, :accent, :onAccent, :card, :field, :line) =
      palette;
  final text = TextStyle(
    color: ink,
    fontFamily: 'Libre Franklin',
    // For what the font does not have, such as another alphabet.
    fontFamilyFallback: const ['.AppleSystemUIFont'],
    fontSize: 16,
    height: 1.5,
    fontWeight: FontWeight.w400,
    letterSpacing: 0,
  );
  final heading = text.copyWith(fontWeight: FontWeight.w800, height: 1.15);
  WidgetStateProperty<OutlinedBorder> shape(BorderSide side) =>
      WidgetStateProperty.resolveWith(
        (states) => states.contains(WidgetState.focused)
            ? RingBorder(ring: accent, side: side)
            : RoundedRectangleBorder(borderRadius: corners, side: side),
      );
  ButtonStyle button({
    required Color foreground,
    Color? background,
    BorderSide side = BorderSide.none,
    EdgeInsets padding = const EdgeInsets.symmetric(
      horizontal: 16,
      vertical: 10,
    ),
  }) => ButtonStyle(
    // In high contrast, a disabled button has the colors of the others: its weight tells it.
    textStyle: WidgetStateProperty.resolveWith(
      (states) => text.copyWith(
        fontWeight: states.contains(WidgetState.disabled)
            ? FontWeight.w400
            : FontWeight.w600,
        height: 1.3,
      ),
    ),
    foregroundColor: WidgetStateProperty.resolveWith(
      (states) => states.contains(WidgetState.disabled) ? soft : foreground,
    ),
    backgroundColor: WidgetStateProperty.resolveWith(
      (states) => states.contains(WidgetState.disabled)
          ? Colors.transparent
          : background ?? Colors.transparent,
    ),
    overlayColor: WidgetStateProperty.resolveWith(
      (states) => states.contains(WidgetState.pressed)
          ? foreground.withValues(alpha: pressedAlpha)
          : states.contains(WidgetState.hovered)
          ? foreground.withValues(alpha: pressedAlpha / 2)
          : Colors.transparent,
    ),
    side: WidgetStateProperty.resolveWith(
      (states) => states.contains(WidgetState.disabled)
          ? BorderSide(color: line)
          : side,
    ),
    shape: shape(side),
    padding: WidgetStatePropertyAll(padding),
    minimumSize: const WidgetStatePropertyAll(Size(44, 44)),
    elevation: const WidgetStatePropertyAll(0),
    splashFactory: NoSplash.splashFactory,
    tapTargetSize: MaterialTapTargetSize.shrinkWrap,
    visualDensity: VisualDensity.standard,
    animationDuration: Duration.zero,
  );
  OutlineInputBorder outline(Color color, double width) => OutlineInputBorder(
    borderRadius: corners,
    borderSide: BorderSide(color: color, width: width),
  );
  return ThemeData(
    brightness: brightness,
    colorScheme: ColorScheme(
      brightness: brightness,
      primary: accent,
      onPrimary: onAccent,
      secondary: accent,
      onSecondary: onAccent,
      error: palette.problem,
      onError: palette.background,
      surface: card,
      onSurface: ink,
      onSurfaceVariant: soft,
      outline: ink,
      outlineVariant: line,
      surfaceTint: Colors.transparent,
    ),
    scaffoldBackgroundColor: palette.background,
    canvasColor: palette.background,
    splashFactory: NoSplash.splashFactory,
    fontFamily: 'Libre Franklin',
    textTheme: TextTheme(
      headlineLarge: heading.copyWith(fontSize: 34),
      headlineMedium: heading.copyWith(fontSize: 24),
      headlineSmall: heading.copyWith(fontSize: 18),
      bodyLarge: text,
      bodyMedium: text,
      bodySmall: text.copyWith(fontSize: 14, color: soft),
      labelLarge: text.copyWith(fontWeight: FontWeight.w600),
      labelMedium: text.copyWith(fontSize: 14, fontWeight: FontWeight.w600),
    ),
    iconTheme: IconThemeData(color: ink, size: 22, applyTextScaling: true),
    filledButtonTheme: FilledButtonThemeData(
      style: button(
        foreground: onAccent,
        background: accent,
        side: BorderSide(color: accent, width: 1.5),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: button(
        foreground: ink,
        side: BorderSide(color: ink, width: 1.5),
      ),
    ),
    textButtonTheme: TextButtonThemeData(
      style: button(
        foreground: ink,
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      ),
    ),
    inputDecorationTheme: InputDecorationThemeData(
      filled: true,
      fillColor: field,
      hoverColor: Colors.transparent,
      isDense: true,
      contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 14),
      border: outline(ink, 1.5),
      enabledBorder: outline(ink, 1.5),
      disabledBorder: outline(line, 1.5),
      focusedBorder: outline(accent, 3),
    ),
    textSelectionTheme: TextSelectionThemeData(
      cursorColor: ink,
      selectionColor: accent.withValues(alpha: 0.3),
    ),
    tooltipTheme: TooltipThemeData(
      decoration: BoxDecoration(color: ink, borderRadius: corners),
      textStyle: text.copyWith(fontSize: 14, color: palette.background),
    ),
    extensions: [Colorful(palette)],
  );
}

/// The palette, for the widgets that Material has no name for.
class Colorful extends ThemeExtension<Colorful> {
  const Colorful(this.palette);

  final Palette palette;

  @override
  Colorful copyWith() => this;

  @override
  Colorful lerp(Colorful? other, double t) => t < 0.5 ? this : other ?? this;
}

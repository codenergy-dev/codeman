import 'package:codeman/look.dart';
import 'package:codeman/sentences.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

/// The contrast of WCAG 2.2, from 1 to 21.
double _contrast(Color one, Color other) {
  final light = [one.computeLuminance(), other.computeLuminance()]..sort();
  return (light[1] + 0.05) / (light[0] + 0.05);
}

void main() {
  test('each theme has the contrast of WCAG: AA, or AAA in high contrast', () {
    for (final theme in ColorTheme.values) {
      final text = theme == ColorTheme.highContrast ? 7.0 : 4.5;
      for (final Palette(
            :background,
            :card,
            :field,
            :ink,
            :soft,
            :accent,
            :onAccent,
            :problem,
          )
          in [theme.light, theme.dark]) {
        for (final (name, color, behind, least) in [
          for (final behind in [background, card, field])
            ('ink', ink, behind, text),
          // Also the text of a disabled button.
          for (final behind in [background, card]) ('soft', soft, behind, text),
          ('the text of a button', onAccent, accent, text),
          ('the text of a problem', problem, card, text),
          // Icons, borders that tell something and the ring of the focus.
          ('soft', soft, field, 3.0),
          for (final behind in [background, card, field]) ...[
            ('accent', accent, behind, 3.0),
            ('problem', problem, behind, 3.0),
          ],
        ]) {
          expect(
            _contrast(color, behind),
            greaterThanOrEqualTo(least),
            reason: '${theme.name}: $name',
          );
        }
        // A pressed button is a mix of its own colors.
        final pressed = Color.alphaBlend(
          onAccent.withValues(alpha: pressedAlpha),
          accent,
        );
        expect(
          _contrast(onAccent, pressed),
          greaterThanOrEqualTo(text),
          reason: '${theme.name}: a pressed button',
        );
      }
    }
  });

  test('the choices come back as they were kept', () {
    const look = Look(
      theme: ColorTheme.olive,
      mode: ThemeMode.dark,
      language: Language.portuguese,
      textPercent: 140,
      view: SetupView.list,
    );
    final read = Look.read(look.text);
    expect(read.text, look.text);
    expect(read.theme, ColorTheme.olive);
    expect(read.view, SetupView.list);
    expect(read.withLanguage(null).view, SetupView.list);
    expect(Look.read(look.withLanguage(null).text).language, isNull);
  });

  test('what is not a choice is left as it is at first', () {
    final first = const Look().text;
    for (final wrong in [
      null,
      '',
      'null',
      '[]',
      '{"theme":"planted","mode":1,"language":"fr","text":900,"view":"x"}',
    ]) {
      expect(Look.read(wrong).text, first);
    }
  });
}

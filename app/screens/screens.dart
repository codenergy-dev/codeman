import 'package:codeman/confirmation.dart';
import 'package:codeman/look.dart';
import 'package:codeman/sentences.dart';
import 'package:codeman/words.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import '../test/support/false_core.dart';
import 'camera.dart';

// Walks through the app with a false core, and writes an image of each step in build/screens/.
// Run it with `node scripts/app-screens.ts`. No release has this file, and no code of the app can
// export its screen: test/release_test.dart checks that.

const _modes = [ThemeMode.light, ThemeMode.dark];
const _smallest = Size(760, 560);

/// The widgets are a Mac's, whatever runs this.
void _walk(String name, Future<void> Function(WidgetTester tester) walk) =>
    testWidgets(
      name,
      walk,
      variant: TargetPlatformVariant.only(TargetPlatform.macOS),
    );

void main() {
  setUpAll(loadFonts);

  for (final language in Language.values) {
    for (final mode in _modes) {
      final look = Look(language: language, mode: mode);
      final name = '${language.code}-${mode.name}';
      _walk('$name-vault', (tester) => _vault(tester, name, look));
      _walk('$name-more', (tester) => _more(tester, name, look));
    }
    final small = Look(language: language, mode: ThemeMode.light);
    _walk(
      '${language.code}-smallest',
      (tester) =>
          _short(tester, '${language.code}-smallest', small, size: _smallest),
    );
    for (final size in [const Size(1080, 720), _smallest]) {
      final name = '${language.code}-140-${size.width.toInt()}';
      final large = Look(
        language: language,
        mode: ThemeMode.light,
        textPercent: Look.textPercents.last,
      );
      _walk(name, (tester) => _short(tester, name, large, size: size));
    }
  }

  for (final theme in ColorTheme.values.skip(1)) {
    for (final mode in _modes) {
      final name = 'theme-${theme.name}-${mode.name}';
      final look = Look(
        theme: theme,
        mode: mode,
        language: Language.portuguese,
      );
      _walk(name, (tester) => _short(tester, name, look));
    }
  }
}

/// All that a person does with the vault, from the first start.
Future<void> _vault(WidgetTester tester, String name, Look look) async {
  final core = FalseCore();
  final walk = Walk(tester, core, name: '$name-vault', look: look);
  await walk.open();
  await walk.photograph('no-vault');

  await walk.tap(Say.create);
  await walk.photograph('create');
  await walk.type('maçã42lua');
  await walk.photograph('typing');
  await walk.tab();
  await walk.type('maçã42luz');
  await walk.enter();
  await walk.photograph('not-the-same');
  await walk.type('maçã42lua');
  await walk.enter();
  await walk.photograph('short-password');
  await walk.tap(Say.chooseAnother);
  await walk.type('uma frase que só eu diria');
  await walk.photograph('long-enough');
  await walk.tab();
  await walk.type('uma frase que só eu diria');
  await walk.enter();
  await walk.photograph('created');
  await walk.tap(Say.dismiss);

  await tester.tap(find.text(walk.say(Say.vault)).first);
  await tester.pumpAndSettle();
  await walk.photograph('locked');
  while (!_hasFocus(walk.say(Say.unlock))) {
    await walk.tab();
  }
  await walk.photograph('tab-on-unlock');
  await walk.press(LogicalKeyboardKey.enter);
  await walk.photograph('unlock-asks');
  await walk.type('wrong');
  await walk.photograph('unlock-typed');
  await walk.enter();
  await walk.photograph('wrong-password');
  for (var wrong = 0; wrong < 4; wrong += 1) {
    await walk.type('wrong');
    await walk.enter();
    if (wrong < 3) await walk.wait(const Duration(seconds: 8));
  }
  await walk.photograph('wait');
  await walk.wait(const Duration(seconds: 3));
  await walk.photograph('wait-less');
  await walk.wait(const Duration(seconds: 8));
  await walk.type(core.password);
  core.isSlow = true;
  await walk.enter();
  await walk.photograph('checking');
  core.release();
  await tester.pumpAndSettle();
  await walk.photograph('unlocked');

  await walk.tap(Say.change);
  await walk.photograph('change');
  await walk.type('abc');
  await walk.tab();
  await walk.type('abc');
  await walk.enter();
  await walk.photograph('change-too-short');
  await walk.type('outra frase que só eu diria');
  await walk.tab();
  await walk.type('outra frase que só eu diria');
  await walk.enter();
  await walk.photograph('change-asks');
  await walk.back();
  await walk.photograph('change-back-empty');
  await walk.type('outra frase que só eu diria');
  await walk.tab();
  await walk.type('outra frase que só eu diria');
  await walk.enter();
  await walk.type(core.password);
  await walk.enter();
  await walk.photograph('changed');
  await walk.tap(Say.dismiss);

  await walk.tap(Say.reset);
  await walk.photograph('reset');
  await walk.type(walk.say(Say.resetWord));
  await walk.photograph('reset-typed');
  await walk.enter();
  await walk.photograph('set-aside');
  await walk.end();
}

/// What a person sees less: problems, the end of a request, and the other screens.
Future<void> _more(WidgetTester tester, String name, Look look) async {
  final core = FalseCore(state: {'state': 'starting'}, isDevelopment: true);
  final walk = Walk(tester, core, name: '$name-more', look: look);
  await walk.open();
  await walk.photograph('starting');
  await walk.tell({
    'state': 'unusable',
    'code': 'unreadable',
    'problem': 'vault.json is not a vault: it is not JSON.',
  });
  await walk.photograph('unusable');
  await walk.tell({
    'state': 'failed',
    'code': 'unsafe-place',
    'problem':
        'Other users can write in /Users/person/Library/Application Support.',
  });
  await walk.photograph('failed');
  await walk.tell({'state': 'failed', 'code': 'another-copy', 'problem': 'x'});
  await walk.photograph('another-copy');
  await walk.tell({
    'state': 'failed',
    'code': 'a-new-code',
    'problem': 'A reason that has no words in the app yet.',
  });
  await walk.photograph('unknown-code');

  await walk.tell(FalseCore.locked());
  await walk.tap(Say.unlock);
  await walk.wait(requestLife);
  await walk.photograph('request-gone');
  await walk.tap(Say.askAgain);
  await walk.photograph('asked-again');
  await walk.press(LogicalKeyboardKey.escape);
  core.tamper = (pairs) => [...pairs]..[2] = ['operation', 'vault.reset'];
  await walk.tap(Say.unlock);
  await walk.photograph('different-request');
  await walk.tell(FalseCore.unlocked());
  await walk.tap(Say.integrations);
  await walk.photograph('not-built');
  core.answers['vault.lock'] = {
    'error': {'code': 'failed', 'message': 'x'},
  };
  await walk.tap(Say.lock);
  await walk.photograph('did-not-lock');
  await walk.tap(Say.appearance);
  await walk.photograph('appearance');
  while (!_hasFocus(walk.say(ColorTheme.slate.title))) {
    await walk.tab();
  }
  await walk.photograph('tab-on-a-theme');
  await tester.ensureVisible(find.text(walk.say(Say.keptHere)));
  await tester.pumpAndSettle();
  await walk.photograph('appearance-end');
  await walk.end();
}

/// The screens with the most in them.
Future<void> _short(
  WidgetTester tester,
  String name,
  Look look, {
  Size size = const Size(1080, 720),
}) async {
  final core = FalseCore();
  final walk = Walk(tester, core, name: name, look: look, size: size);
  await walk.open();
  await walk.tap(Say.create);
  await walk.type('maçã42lua');
  await walk.tab();
  await walk.type('maçã42lua');
  await walk.enter();
  await walk.photograph('short-password');
  await walk.tap(Say.keepShort);
  await walk.photograph('created');
  await walk.tap(Say.unlock);
  await walk.type('wrong');
  await walk.enter();
  await walk.photograph('wrong-password');
  for (var wrong = 0; wrong < 2; wrong += 1) {
    await walk.type('wrong');
    await walk.enter();
  }
  await walk.photograph('wait');
  await walk.wait(const Duration(seconds: 2));
  await walk.type(core.password);
  await walk.enter();
  await walk.photograph('unlocked');
  await walk.tap(Say.change);
  await walk.photograph('change');
  await walk.type('outra frase que só eu diria');
  await walk.tab();
  await walk.type('outra frase que só eu diria');
  await walk.enter();
  await walk.photograph('change-asks');
  await walk.back();
  await walk.photograph('change-back-empty');
  await walk.press(LogicalKeyboardKey.escape);
  await walk.tell({
    'state': 'unusable',
    'code': 'unreadable',
    'problem': 'vault.json is not a vault: it is not JSON.',
  });
  await walk.tap(Say.reset);
  await walk.photograph('reset');
  await walk.press(LogicalKeyboardKey.escape);
  await walk.tap(Say.appearance);
  await walk.photograph('appearance');
  await tester.ensureVisible(find.text(walk.say(Say.keptHere)));
  await tester.pumpAndSettle();
  await walk.photograph('appearance-end');
  await walk.end();
}

/// Whether the keyboard's focus is on the button with these words.
bool _hasFocus(String text) {
  final node = FocusManager.instance.primaryFocus;
  final focused = node?.context;
  if (focused == null || node is FocusScopeNode) return false;
  return find
      .descendant(
        of: find.byElementPredicate((element) => element == focused),
        matching: find.text(text),
      )
      .evaluate()
      .isNotEmpty;
}

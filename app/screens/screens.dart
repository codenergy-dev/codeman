import 'package:codeman/confirmation.dart';
import 'package:codeman/look.dart';
import 'package:codeman/sentences.dart';
import 'package:codeman/words.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import '../test/support/false_core.dart';
import '../test/support/false_report.dart' as reports;
import 'camera.dart';

// Walks through the app with a false core, and writes an image of each step in build/screens/.
// Run it with `node scripts/app-screens.ts`. No release has this file, and no code of the app can
// export its screen: test/release_test.dart checks that.

const _modes = [ThemeMode.light, ThemeMode.dark];
const _smallest = Size(760, 560);

/// Tall enough for a whole setup, which a person scrolls.
const _tall = Size(1080, 1640);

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
      _walk('$name-check', (tester) => _check(tester, name, look));
      _walk('$name-setup', (tester) => _setups(tester, name, look));
    }
    final small = Look(language: language, mode: ThemeMode.light);
    _walk(
      '${language.code}-smallest',
      (tester) =>
          _short(tester, '${language.code}-smallest', small, size: _smallest),
    );
    _walk(
      '${language.code}-smallest-setup',
      (tester) => _shortSetup(
        tester,
        '${language.code}-smallest-setup',
        small,
        size: _smallest,
      ),
    );
    for (final size in [const Size(1080, 720), _smallest]) {
      final name = '${language.code}-140-${size.width.toInt()}';
      final large = Look(
        language: language,
        mode: ThemeMode.light,
        textPercent: Look.textPercents.last,
      );
      _walk(name, (tester) => _short(tester, name, large, size: size));
      _walk(
        '$name-setup',
        (tester) => _shortSetup(tester, '$name-setup', large, size: size),
      );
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
      _walk(
        '$name-setup',
        (tester) => _shortSetup(tester, '$name-setup', look, size: _tall),
      );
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
  await walk.tap(Say.log);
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

/// The Integrations screen, from no vault to a result, and the ways in which a check ends.
Future<void> _check(WidgetTester tester, String name, Look look) async {
  final core = FalseCore();
  final walk = Walk(tester, core, name: '$name-check', look: look);
  await walk.open();
  await walk.tap(Say.integrations);
  await walk.photograph('no-vault');
  await walk.tell(FalseCore.locked());
  await walk.photograph('locked');
  await walk.tap(Say.unlock);
  await walk.type(core.password);
  await walk.enter();
  await walk.photograph('not-checked');

  core.isSlowToCheck = true;
  await walk.tap(Say.check);
  await walk.photograph('checking');
  await core.progress('acme-corp', 14, 40);
  await tester.pumpAndSettle();
  await walk.photograph('checking-a-repository');
  await walk.tap(Say.stop);
  await walk.photograph('stopped');
  core.answers['doctor.check'] = {
    'error': {'code': 'busy', 'message': 'No broker answers yet.'},
  };
  await walk.tap(Say.check);
  await walk.photograph('did-not-end');

  core
    ..isSlowToCheck = false
    ..report = reports.five();
  await walk.tap(Say.tryAgain);
  await walk.photograph('checked');
  await walk.tap(Say.howToFix);
  await walk.photograph('first-to-fix');
  await walk.back();
  while (!_hasFocus(walk.say(Say.identity))) {
    await walk.tab();
  }
  await walk.photograph('tab-on-a-unit');
  await walk.press(LogicalKeyboardKey.arrowDown);
  await walk.photograph('arrow-down');
  await walk.press(LogicalKeyboardKey.enter);
  await walk.photograph('without-an-answer');
  await walk.press(LogicalKeyboardKey.escape);
  await walk.photograph('back-on-the-unit');
  core.isSlowToCheck = true;
  await walk.tap(Say.checkAgain);
  await core.progress('acme-corp', 2, 5);
  await tester.pumpAndSettle();
  await walk.photograph('checking-again');
  await walk.tell(FalseCore.locked());
  await walk.photograph('locked-meanwhile');

  core.isSlowToCheck = false;
  await walk.tap(Say.tryAgain);
  await walk.photograph('unlock-to-check');
  await walk.type(core.password);
  await walk.enter();
  await walk.photograph('checked-after-unlock');
  await walk.tap(Say.howToFix);
  await walk.tell(FalseCore.locked());
  await walk.photograph('a-unit-locked');
  await walk.back();
  await walk.photograph('checked-and-locked');
  await walk.tap(Say.list);
  await walk.photograph('list-and-locked');
  await walk.tap(Say.diagram);
  await walk.tell(FalseCore.unlocked());
  core.report = {
    ...reports.five(),
    'checked': DateTime(2025, 3, 4, 14, 5).toUtc().toIso8601String(),
  };
  await walk.tap(Say.checkAgain);
  await walk.tell(FalseCore.locked());
  await walk.photograph('of-another-day');
  await walk.tell({'state': 'missing'});
  await walk.photograph('set-aside');
  await walk.tell(FalseCore.locked());
  await walk.photograph('locked-without-result');
  await walk.tell(FalseCore.unlocked());
  core.report = reports.nothingConnected();
  await walk.tap(Say.check);
  await walk.photograph('nothing-connected');
  core.report = reports.givenUpKey();
  await walk.tap(Say.checkAgain);
  await walk.photograph('only-a-warning');
  await walk.tap(Say.howToFix);
  await walk.photograph('a-command');
  await walk.press(LogicalKeyboardKey.pageDown);
  await walk.photograph('a-command-end');
  await walk.end();
}

/// Setups of every size, whole.
Future<void> _setups(WidgetTester tester, String name, Look look) async {
  final core = FalseCore(state: FalseCore.unlocked());
  final walk = Walk(tester, core, name: '$name-setup', look: look, size: _tall);
  await walk.open();
  await walk.tap(Say.integrations);
  var action = Say.check;
  for (final (step, report) in [
    ('one-repository', reports.oneGood()),
    ('five', reports.five()),
    ('three-organizations', reports.threeOrganizations()),
    ('two-hundred', reports.twoHundred()),
    ('without-google', reports.withoutGoogle()),
  ]) {
    core.report = report;
    await walk.tap(action);
    action = Say.checkAgain;
    await walk.tap(Say.lensProblems);
    await walk.tap(Say.diagram);
    await walk.photograph('$step-diagram');
    await walk.tap(Say.list);
    await walk.photograph('$step-list');
    if (step == 'three-organizations') {
      for (final lens in [Say.lensRun, Say.lensCredentials]) {
        await walk.tap(lens);
        await walk.photograph('list-${lens.english.split(' ').last}');
        await walk.tap(Say.diagram);
        await walk.photograph('diagram-${lens.english.split(' ').last}');
        await walk.tap(Say.list);
      }
    }
    if (step == 'two-hundred') {
      await walk.tap(Say.everyRepository);
      await walk.photograph('every-repository');
      await walk.tap(Say.fewerRepositories);
      await walk.tap(Say.unread.put('count', '100'));
      await walk.photograph('not-read');
      await walk.back();
    }
  }
  await walk.end();
}

/// The Integrations screen with the most in it.
Future<void> _shortSetup(
  WidgetTester tester,
  String name,
  Look look, {
  required Size size,
}) async {
  final core = FalseCore(state: FalseCore.unlocked())
    ..report = reports.threeOrganizations();
  final walk = Walk(tester, core, name: name, look: look, size: size);
  await walk.open();
  await walk.tap(Say.integrations);
  await walk.photograph('not-checked');
  await walk.tap(Say.check);
  await walk.photograph('checked');
  await tester.ensureVisible(find.text(walk.say(Say.highlight)));
  await tester.pumpAndSettle();
  await walk.photograph('as-it-comes');
  await walk.tap(Say.diagram);
  await walk.tap(Say.lensRun);
  await walk.photograph('diagram');
  while (!_hasFocus(walk.say(Say.database))) {
    await walk.tab();
  }
  await walk.photograph('tab-on-firestore');
  await tester.ensureVisible(find.text(walk.say(Say.credentials)).last);
  await tester.pumpAndSettle();
  await walk.tap(Say.credentials);
  await walk.photograph('a-unit');
  await walk.press(LogicalKeyboardKey.pageDown);
  await walk.photograph('a-unit-further');
  await walk.back();
  await walk.tell(FalseCore.locked());
  await tester.ensureVisible(find.text(walk.say(Say.integrations)).last);
  await tester.pumpAndSettle();
  await walk.photograph('checked-and-locked');
  await walk.end();
}

/// The other screens with the most in them.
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

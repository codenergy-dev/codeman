import 'dart:io';

import 'package:codeman/app.dart';
import 'package:codeman/confirmation.dart';
import 'package:codeman/look.dart';
import 'package:codeman/sentences.dart';
import 'package:codeman/words.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/false_core.dart';

const _right = 'right password of the tests';

final _sentences = Sentences(File('assets/sentences.json').readAsStringSync());

Future<void> _open(
  WidgetTester tester, {
  Look look = const Look(language: Language.english),
}) async {
  tester.view.physicalSize = const Size(1080, 1400);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final (core, _) = await begun();
  addTearDown(core.dispose);
  await tester.pumpWidget(
    CodemanApp(core: core, sentences: _sentences, look: look),
  );
  await tester.pumpAndSettle();
}

extension on WidgetTester {
  Future<void> choose(String text) async {
    await tap(find.text(text).last);
    await pumpAndSettle();
  }

  Future<void> type(Finder field, String text) async {
    await enterText(field, text);
    await pump();
  }

  /// Answers the confirmation that is open.
  Future<void> confirm(String password) async {
    await type(find.byType(TextField).last, password);
    await testTextInput.receiveAction(TextInputAction.done);
    await pumpAndSettle();
  }

  Future<void> tell(FalseCore core, Map<String, Object?> state) async {
    await core.tell(state);
    await pumpAndSettle();
  }

  Future<void> fillNew(String password, [String? again]) async {
    final fields = find.byType(TextField);
    await type(fields.at(0), password);
    await type(fields.at(1), again ?? password);
  }
}

void main() {
  group('what the person sees', () {
    testWidgets('T-9: no state and no message makes the app ask for anything', (
      tester,
    ) async {
      final core = FalseCore();
      await _open(tester);
      final states = [
        {'state': 'starting'},
        {'state': 'missing'},
        FalseCore.locked(),
        FalseCore.unlocked(),
        {'state': 'unusable', 'code': 'unreadable', 'problem': 'x'},
        {'state': 'failed', 'code': 'not-started', 'problem': 'x'},
        FalseCore.locked(),
        {'state': 'planted'},
      ];
      for (final state in states) {
        await tester.tell(core, state);
        expect(find.byType(EditableText), findsNothing);
        expect(find.byType(Dialog), findsNothing);
      }
      expect(core.asked, isEmpty);
    });

    testWidgets('T-8, T-9: unlocking shows what it lets before the password', (
      tester,
    ) async {
      final core = FalseCore(state: FalseCore.locked());
      await _open(tester);
      await tester.choose('Unlock');
      expect(core.operations, ['vault.unlock']);
      expect(find.text('Unlock the vault'), findsOneWidget);
      expect(
        find.textContaining('every program of your user can make safe reads'),
        findsOneWidget,
      );
      expect(find.byType(TextField), findsOneWidget);
      await tester.confirm(_right);
      expect(find.byType(Dialog), findsNothing);
      expect(find.text('The vault is unlocked until 2:32 PM'), findsOneWidget);
    });

    testWidgets('T-5: a request that is not what was asked gets no password', (
      tester,
    ) async {
      final core = FalseCore(state: FalseCore.locked());
      await _open(tester);
      for (final tamper in <List<List<String>> Function(List<List<String>>)>[
        (pairs) => pairs..[2] = ['operation', 'vault.change-password'],
        (pairs) => pairs..[0] = ['vault', 'CQkJCQkJCQkJCQkJCQkJCQ'],
        (pairs) => pairs..[3] = ['class', 'safe-read'],
        (pairs) => pairs..add(['fact.planted', 'x']),
        (pairs) => pairs..removeLast(),
      ]) {
        core.tamper = tamper;
        core.asked.clear();
        await tester.choose('Unlock');
        expect(find.byType(EditableText), findsNothing);
        expect(find.textContaining('is not what you asked for'), findsOne);
        expect(core.operations, ['vault.unlock', 'cancel']);
        await tester.choose('Got it');
      }
    });

    testWidgets('T-5: a new request, after a wrong password, is read again', (
      tester,
    ) async {
      final core = FalseCore(state: FalseCore.locked());
      await _open(tester);
      await tester.choose('Unlock');
      core.tamper = (pairs) => pairs..[2] = ['operation', 'service.connect'];
      await tester.confirm('wrong');
      expect(find.byType(EditableText), findsNothing);
      expect(find.textContaining('is not what you asked for'), findsOneWidget);
    });

    testWidgets('T-12: every screen says until when, with a way to lock', (
      tester,
    ) async {
      final core = FalseCore(state: FalseCore.unlocked(), isDevelopment: true);
      await _open(tester);
      for (final screen in Screen.values) {
        await tester.tap(find.text(screen.title.english).first);
        await tester.pumpAndSettle();
        expect(find.text('Until 2:32 PM'), findsOneWidget);
        expect(find.widgetWithText(OutlinedButton, 'Lock'), findsOneWidget);
      }
      await tester.choose('Lock');
      expect(core.operations, ['vault.lock']);
      expect(find.text('Vault locked'), findsOneWidget);
      expect(find.text('Lock'), findsNothing);
    });

    testWidgets('T-12: a lock that did not work is said', (tester) async {
      final core = FalseCore(state: FalseCore.unlocked());
      await _open(tester);
      core.answers['vault.lock'] = {
        'error': {'code': 'failed', 'message': 'x'},
      };
      await tester.choose('Lock');
      expect(find.text(Say.didNotLock.english), findsOneWidget);
      // It says nothing of the next time.
      await tester.tell(core, FalseCore.locked());
      await tester.tell(core, FalseCore.unlocked());
      expect(find.text(Say.didNotLock.english), findsNothing);
    });

    testWidgets('only a development build lists a screen that is not built', (
      tester,
    ) async {
      FalseCore();
      await _open(tester);
      final built = Screen.values.where((screen) => screen.isBuilt);
      expect(built, [Screen.vault, Screen.appearance]);
      for (final screen in Screen.values) {
        expect(
          find.text(screen.title.english),
          screen.isBuilt ? findsAtLeast(1) : findsNothing,
        );
      }
    });
  });

  group('a confirmation', () {
    testWidgets('P-13: it gives back the bytes that it showed', (tester) async {
      final core = FalseCore(state: FalseCore.locked());
      await _open(tester);
      final sent = <String>[];
      core.tamper = (pairs) {
        sent.add(pairs[1][1]);
        return pairs;
      };
      await tester.choose('Unlock');
      await tester.confirm('wrong');
      await tester.confirm(_right);
      expect(core.operations, ['vault.unlock', 'confirm', 'again', 'confirm']);
      expect(sent, hasLength(2));
      expect(sent.toSet(), hasLength(2));
      expect(core.passwords, ['wrong', _right]);
    });

    testWidgets('B-8: after wrong passwords it waits, and says how long', (
      tester,
    ) async {
      final core = FalseCore(state: FalseCore.locked());
      await _open(tester);
      await tester.choose('Unlock');
      for (var wrong = 0; wrong < 2; wrong += 1) {
        await tester.confirm('wrong');
        expect(find.textContaining("not the vault's password"), findsOne);
      }
      await tester.confirm('wrong');
      expect(find.text('Try again in 1 s.'), findsOneWidget);
      // What is typed meanwhile is kept, and not sent.
      await tester.confirm(_right);
      expect(core.passwords, ['wrong', 'wrong', 'wrong']);
      await tester.pump(const Duration(seconds: 1));
      expect(find.textContaining('Try again in'), findsNothing);
      await tester.testTextInput.receiveAction(TextInputAction.done);
      await tester.pumpAndSettle();
      expect(find.text('Vault unlocked'), findsOneWidget);
    });

    testWidgets('P-4: after two minutes it asks for a new request', (
      tester,
    ) async {
      final core = FalseCore(state: FalseCore.locked());
      await _open(tester);
      await tester.choose('Unlock');
      await tester.type(find.byType(TextField), _right);
      await tester.pump(requestLife);
      await tester.pumpAndSettle();
      expect(find.byType(EditableText), findsNothing);
      await tester.choose('Ask again');
      expect(core.operations, ['vault.unlock', 'again']);
      expect(
        tester.widget<EditableText>(find.byType(EditableText)).controller.text,
        isEmpty,
      );
      await tester.confirm(_right);
      expect(find.text('Vault unlocked'), findsOneWidget);
    });

    testWidgets('Escape gives up, and the core forgets the request', (
      tester,
    ) async {
      final core = FalseCore(state: FalseCore.locked());
      await _open(tester);
      await tester.choose('Unlock');
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(find.byType(Dialog), findsNothing);
      expect(core.operations, ['vault.unlock', 'cancel']);
    });

    testWidgets('it closes when the vault locks meanwhile', (tester) async {
      final core = FalseCore(state: FalseCore.unlocked());
      await _open(tester);
      await tester.choose('Change password…');
      await tester.fillNew('a sentence of the tests');
      await tester.choose('Continue');
      expect(find.byType(Dialog), findsOneWidget);
      await tester.tell(core, FalseCore.locked());
      expect(find.byType(Dialog), findsNothing);
      expect(find.textContaining('locked meanwhile'), findsOneWidget);
      // The form does not come back by itself.
      await tester.tell(core, FalseCore.unlocked());
      expect(find.byType(EditableText), findsNothing);
    });
  });

  group('a password', () {
    testWidgets('V-13: a short one needs a yes, after the warning', (
      tester,
    ) async {
      final core = FalseCore();
      await _open(tester);
      await tester.choose('Create the vault…');
      await tester.fillNew('123 short');
      await tester.choose('Create the vault');
      expect(find.textContaining('could guess it'), findsOneWidget);
      expect(find.text('Vault locked'), findsNothing);
      await tester.choose('Keep this password');
      expect(
        [
          for (final line in core.asked)
            (line['args']! as Map<String, Object?>)['accepts-short'],
        ],
        [false, true],
      );
      expect(find.text(Say.created.english), findsOneWidget);
      expect(find.text('Vault locked'), findsOneWidget);
    });

    testWidgets('the core refuses one, and its words are the app’s', (
      tester,
    ) async {
      FalseCore();
      await _open(tester, look: const Look(language: Language.portuguese));
      await tester.choose('Criar o cofre…');
      await tester.fillNew('curta');
      await tester.choose('Criar o cofre');
      expect(find.text('Use pelo menos 8 caracteres.'), findsOneWidget);
      for (final field in tester.widgetList<EditableText>(
        find.byType(EditableText),
      )) {
        expect(field.controller.text, isEmpty);
      }
    });

    testWidgets('two that are not the same never leave the window', (
      tester,
    ) async {
      final core = FalseCore();
      await _open(tester);
      await tester.choose('Create the vault…');
      await tester.fillNew('a sentence of the tests', 'another sentence');
      await tester.choose('Create the vault');
      expect(find.text(Say.notTheSame.english), findsOneWidget);
      expect(core.asked, isEmpty);
    });

    testWidgets('L-2: no field keeps one after it is sent, or suggests one', (
      tester,
    ) async {
      final core = FalseCore(state: FalseCore.unlocked());
      await _open(tester);
      await tester.choose('Change password…');
      await tester.fillNew('a sentence of the tests');
      await tester.choose('Continue');
      Iterable<EditableText> fields() => tester.widgetList<EditableText>(
        find.byType(EditableText, skipOffstage: false),
      );
      // The two of the new one, behind the question for the current one.
      expect(fields(), hasLength(3));
      for (final field in fields()) {
        expect(field.controller.text, isEmpty);
        expect(field.obscureText, isTrue);
        expect(field.enableSuggestions, isFalse);
        expect(field.autocorrect, isFalse);
      }
      core.isSlow = true;
      await tester.type(find.byType(TextField).last, _right);
      await tester.testTextInput.receiveAction(TextInputAction.done);
      await tester.pump();
      expect(find.text('Checking…'), findsOneWidget);
      expect(fields().every((field) => field.controller.text == ''), isTrue);
      core.release();
      await tester.pumpAndSettle();
      expect(find.textContaining('has a new password'), findsOneWidget);
    });

    testWidgets('a changed state before the answer loses no news', (
      tester,
    ) async {
      final core = FalseCore();
      await _open(tester);
      await tester.choose('Create the vault…');
      await tester.fillNew('a sentence of the tests');
      core.isSlowToCreate = true;
      await tester.choose('Create the vault');
      await tester.tell(core, FalseCore.locked());
      expect(find.text(Say.created.english), findsNothing);
      core.release();
      await tester.pumpAndSettle();
      expect(find.text(Say.created.english), findsOneWidget);
    });
  });

  group('starting again', () {
    testWidgets('O-6: only the typed word sets the vault aside', (
      tester,
    ) async {
      final core = FalseCore(state: FalseCore.locked());
      await _open(tester);
      await tester.choose('Set the vault aside…');
      for (final wrong in ['', 'yes', 'rese']) {
        await tester.confirm(wrong);
        await tester.choose('Set it aside');
        expect(core.asked, isEmpty);
      }
      await tester.confirm('reset');
      expect(core.operations, ['vault.reset']);
      expect(find.textContaining('/Codeman/vault.json.old-'), findsOneWidget);
      expect(find.text('There is no vault yet'), findsOneWidget);
    });
  });

  group('how the app looks', () {
    testWidgets('a choice is applied and kept', (tester) async {
      final core = FalseCore();
      await _open(tester);
      await tester.choose('Appearance');
      await tester.choose('Português (Brasil)');
      expect(find.text('Aparência'), findsAtLeast(1));
      await tester.choose('Escuro');
      await tester.choose('140%');
      await tester.choose('Alto contraste');
      final kept = Look.read(core.look);
      expect(kept.language, Language.portuguese);
      expect(kept.mode, ThemeMode.dark);
      expect(kept.textPercent, 140);
      expect(kept.theme, ColorTheme.highContrast);
      final context = tester.element(find.text('Aparência').first);
      expect(Theme.of(context).scaffoldBackgroundColor, Colors.black);
      expect(MediaQuery.textScalerOf(context).scale(10), 14);
    });

    testWidgets('it speaks the system’s language until one is chosen', (
      tester,
    ) async {
      FalseCore();
      for (final (locale, title) in [
        (const Locale('pt', 'PT'), 'Cofre'),
        (const Locale('fr'), 'Vault'),
      ]) {
        tester.platformDispatcher.localeTestValue = locale;
        addTearDown(tester.platformDispatcher.clearLocaleTestValue);
        await _open(tester, look: const Look());
        expect(find.text(title), findsAtLeast(1));
        await tester.pumpWidget(const SizedBox());
      }
    });
  });

  testWidgets('a field that waits is still a field, and takes no typing', (
    tester,
  ) async {
    // Flutter crashes on macOS, with a screen reader on, when a field is disabled or read-only at
    // the moment that its text changes. See docs/operator/mac-app.md#a-field-is-never-disabled.
    final handle = tester.ensureSemantics();
    final core = FalseCore();
    await _open(tester);
    Future<void> check(int count) async {
      final fields = find.byType(EditableText);
      expect(fields, findsNWidgets(count));
      for (var index = 0; index < count; index += 1) {
        expect(
          tester.getSemantics(fields.at(index)),
          isSemantics(isTextField: true, isEnabled: true, isReadOnly: false),
        );
        final controller = tester
            .widget<EditableText>(fields.at(index))
            .controller;
        final before = controller.text;
        await tester.type(fields.at(index), 'typed while it waits');
        expect(controller.text, before);
      }
    }

    core.isSlowToCreate = true;
    await tester.choose('Create the vault…');
    await tester.fillNew(_right);
    await tester.tap(find.text('Create the vault').last);
    await tester.pump();
    await check(2);
    core.release();
    await tester.tell(core, FalseCore.locked());
    core.isSlow = true;
    await tester.choose('Unlock');
    await tester.confirm(_right);
    expect(find.text('Checking…'), findsOneWidget);
    await check(1);
    core.release();
    await tester.pumpAndSettle();
    handle.dispose();
  });

  test('no field of the app is ever disabled or read-only', () {
    final sources = Directory('lib').listSync().whereType<File>();
    for (final file in sources) {
      expect(
        RegExp(r'\b(enabled|readOnly):').hasMatch(file.readAsStringSync()),
        isFalse,
        reason: file.path,
      );
    }
  });

  testWidgets('every control has a name, a role and a size for a hand', (
    tester,
  ) async {
    final handle = tester.ensureSemantics();
    final core = FalseCore();
    await _open(tester);
    Future<void> check() async {
      await expectLater(tester, meetsGuideline(labeledTapTargetGuideline));
      await expectLater(tester, meetsGuideline(iOSTapTargetGuideline));
      await expectLater(tester, meetsGuideline(textContrastGuideline));
    }

    await check();
    await tester.choose('Create the vault…');
    await check();
    expect(
      tester.getSemantics(find.byType(EditableText).first),
      isSemantics(isTextField: true, isObscured: true, label: 'New password'),
    );
    await tester.tell(core, FalseCore.locked());
    await tester.choose('Unlock');
    await check();
    await tester.choose('Cancel');
    await tester.choose('Appearance');
    await check();
    expect(
      tester.getSemantics(find.widgetWithText(OutlinedButton, '100%')),
      isSemantics(isChecked: true, isInMutuallyExclusiveGroup: true),
    );
    expect(
      tester.getSemantics(find.widgetWithText(TextButton, 'Appearance')),
      isSemantics(isSelected: true, isButton: true),
    );
    handle.dispose();
  });
}

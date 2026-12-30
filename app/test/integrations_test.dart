import 'dart:convert';
import 'dart:io';

import 'package:codeman/app.dart';
import 'package:codeman/catalogue.dart';
import 'package:codeman/look.dart';
import 'package:codeman/page.dart';
import 'package:codeman/report.dart';
import 'package:codeman/sentences.dart';
import 'package:codeman/setup.dart';
import 'package:codeman/setup_diagram.dart';
import 'package:codeman/setup_list.dart';
import 'package:codeman/symbols.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/false_core.dart';
import 'support/false_report.dart';

final _sentences = Sentences(File('assets/sentences.json').readAsStringSync());
final _json = File('assets/catalogue.json').readAsStringSync();
final _catalogue = Catalogue(_json);
final _checks = (jsonDecode(_json) as Json)['checks']! as Json;
final _reasons = (jsonDecode(_json) as Json)['reasons']! as Json;

Setup _setup(Json result) => Setup.of(Report.read(result));
List<String> _names(Iterable<Unit> units) => [
  for (final unit in units) unit.fullName.english,
];

Future<void> _open(
  WidgetTester tester, {
  Look look = const Look(language: Language.english),
  Size size = const Size(1080, 1800),
}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final (core, _) = await begun();
  addTearDown(core.dispose);
  await tester.pumpWidget(
    CodemanApp(
      core: core,
      sentences: _sentences,
      catalogue: _catalogue,
      look: look,
    ),
  );
  await tester.pumpAndSettle();
  await tester.tap(find.text('Integrations'));
  await tester.pumpAndSettle();
}

/// A text, whatever the places where it may break.
Finder _path(String text) => find.byWidgetPredicate(
  (widget) =>
      widget is Text &&
      widget.data?.replaceAll('\u200b', '').contains(text) == true,
);

extension on WidgetTester {
  Future<void> choose(String text) async {
    final found = _path(text).last;
    await ensureVisible(found);
    await pumpAndSettle();
    await tap(found);
    await pumpAndSettle();
  }

  /// Goes to a button by the keyboard, and presses it.
  Future<void> pressByKey(String text) async {
    while (focused != text) {
      await key(LogicalKeyboardKey.tab);
    }
    await key(LogicalKeyboardKey.enter);
  }

  Future<void> tell(FalseCore core, Map<String, Object?> state) async {
    await core.tell(state);
    await pumpAndSettle();
  }

  Future<void> confirm(String password) async {
    await enterText(find.byType(TextField), password);
    await testTextInput.receiveAction(TextInputAction.done);
    await pumpAndSettle();
  }

  Future<void> key(LogicalKeyboardKey key) async {
    await sendKeyEvent(key);
    await pumpAndSettle();
  }

  /// The words of the button that has the focus.
  String get focused {
    final node = FocusManager.instance.primaryFocus!;
    if (node is FocusScopeNode) return '';
    final context = node.context!;
    final texts = find.descendant(
      of: find.byElementPredicate((element) => element == context),
      matching: find.byType(Text),
    );
    return widgetList<Text>(texts)
        .map((text) => text.data!.replaceAll('\u200b', ''))
        .join(' ');
  }
}

void main() {
  final all = {
    'one': oneGood(),
    'five': five(),
    'three': threeOrganizations(),
    'two hundred': twoHundred(),
    'without Google': withoutGoogle(),
    'a key': givenUpKey(),
    'nothing': nothingConnected(),
  };

  group('a report', () {
    test('the ones of these tests have only what doctor may give', () {
      for (final report in all.values) {
        final Report(:findings, :organizations) = Report.read(report);
        for (final finding in [
          ...findings,
          for (final one in organizations) ...[
            ...one.findings,
            for (final repository in one.repositories) ...repository.findings,
          ],
        ]) {
          final codes = (_checks[finding.check]! as Json)['codes']! as Json;
          final code = codes[finding.code] as Json?;
          expect(
            code?['status'] ??
                (_reasons[finding.code] == null ? null : 'cannot-tell'),
            finding.status.code,
            reason: finding.key,
          );
          final said = _catalogue.sentence(finding).english;
          expect(said, isNot(contains('{')), reason: finding.key);
          expect(said, isNot(contains('one that is not named')));
        }
      }
    });

    test('every check of the catalogue belongs to a unit', () {
      for (final check in _checks.keys) {
        expect(partOf(check), isNotNull, reason: check);
      }
    });

    test('D-2: what this app does not know is never good', () {
      final setup = _setup(
        result([finding('planted.check', 'planted', 'planted')], []),
      );
      expect(setup.units.single.condition, Condition.cannotTell);
      expect(setup.units.single.found.single.finding.status, Status.cannotTell);
      for (final wrong in <Json>[
        {},
        {'checked': 'x', 'report': <String, Object?>{}},
        result([
          {'check': 'x'},
        ], []),
        result([], [
          {'organization': untrusted('x')},
        ]),
      ]) {
        expect(() => Report.read(wrong), throwsFormatException);
      }
    });

    test('names from a service are one short line, with nothing hidden', () {
      expect(nameOf(untrusted('a\u202eb\nc')), r'a\u{202e}b\u{a}c');
      expect(nameOf(untrusted('é' * 300)).length, 200);
      final setup = _setup(
        result(shared(), [
          organization('acme-corp', [
            repository('{names}', [
              onProblem('workflow.pin', 'pipeline-ref', {
                'file': untrusted('a.yml'),
                'line': 3,
                'ref': untrusted('{line}\u200b'),
              }),
            ]),
          ]),
        ]),
      );
      // A name that looks like one of the catalogue's is not filled in.
      expect(
        _catalogue.sentence(setup.toFix.single.$2.finding).english,
        startsWith(r'a.yml, line 3, pins {line}\u{200b}, which'),
      );
    });

    test('the addresses are the core’s', () {
      final source = File('../src/operator/documentation.ts');
      expect(source.readAsStringSync(), contains(r'/blob/${ref}/${path}'));
      expect(
        File('../src/action.ts').readAsStringSync(),
        contains('"codenergy-dev/codeman"'),
      );
      expect(
        Catalogue.documentation,
        'https://github.com/codenergy-dev/codeman/blob/main/',
      );
    });
  });

  group('the setup', () {
    test(
      'a repository is shown alone when it needs something, up to three',
      () {
        List<String> repositories(Json report) => _names(
          _setup(report).units.where((unit) => unit.part == Part.repository),
        );
        expect(repositories(all['one']!), ['api']);
        expect(repositories(all['five']!), [
          'billing',
          'website',
          '2 up to date',
          'handbook',
        ]);
        expect(repositories(all['three']!), [
          'example-games/engine',
          '3 waiting for another fix',
          '5 up to date',
          'example-games/art',
        ]);
        expect(repositories(all['two hundred']!), [
          'service-013',
          'service-026',
          'service-039',
          '4 more that need something',
          'service-060',
          '88 up to date',
          '4 without Codeman',
          '100 not read',
        ]);
        expect(_setup(all['two hundred']!).each, hasLength(96));
      },
    );

    test('the first thing to fix is what the most depends on', () {
      final setup = _setup(all['three']!);
      expect(
        [for (final (unit, _) in setup.toFix) unit.fullName.english],
        [
          'Secrets and variables',
          'Identity provider',
          'Pool of organizations',
          'example-games/engine',
        ],
      );
      expect(setup.toFix.first.$2.places, [
        'acme-labs/notebooks',
        'acme-labs/vision',
        'acme-labs/speech',
      ]);
      expect(_names(Lens.problems.of(setup)), [
        for (final (unit, _) in setup.toFix) unit.fullName.english,
      ]);
      // The same problem in seven repositories is one thing to do.
      final large = _setup(all['two hundred']!);
      expect(large.toFix, hasLength(1));
      expect(large.toFix.single.$2.places, hasLength(7));
      expect(large.toFix.single.$1.repositories, hasLength(7));
    });

    test('a problem comes before a warning', () {
      final setup = _setup(all['five']!);
      expect(
        [for (final (_, found) in setup.toFix) found.finding.status],
        [Status.problem, Status.warning, Status.warning],
      );
    });

    test('D-2: a unit without an answer is not good', () {
      final setup = _setup(all['one']!);
      final account = setup.units.firstWhere(
        (unit) => unit.part == Part.account,
      );
      expect(account.condition, Condition.cannotTell);
      expect(setup.counts[Status.cannotTell], 1);
    });

    test('a service that is not connected is one unit', () {
      final setup = _setup(all['without Google']!);
      expect(setup.notConnected, [Service.google]);
      expect(setup.isNothingConnected, isFalse);
      final google = setup.blocks.firstWhere(
        (block) => block.service == Service.google,
      );
      expect(google.units.single.part, Part.connection);
      expect(_setup(all['nothing']!).isNothingConnected, isTrue);
    });

    test('the path of a run goes through what it needs, in order', () {
      final setup = _setup(all['five']!);
      final steps = [for (final unit in Lens.run.of(setup)) unit.step];
      expect(steps, [1, 1, 1, 2, 3, 4, 5, 6, 7, 8, 8]);
    });

    test('what a unit depends on depends on it in the other direction', () {
      for (final report in all.values) {
        final setup = _setup(report);
        for (final unit in setup.units) {
          for (final other in setup.dependsOn(unit)) {
            expect(setup.neededBy(other), contains(unit));
          }
        }
      }
    });
  });

  group('the screen', () {
    testWidgets('T-9: it checks nothing until the person asks', (tester) async {
      final core = FalseCore();
      await _open(tester);
      expect(find.text('There is no vault yet'), findsOneWidget);
      for (final state in [
        FalseCore.locked(),
        {'state': 'unusable', 'code': 'unreadable', 'problem': 'x'},
        FalseCore.unlocked(),
      ]) {
        await core.tell(state);
        await tester.pumpAndSettle();
      }
      expect(core.asked, isEmpty);
      core.report = all['five']!;
      await tester.choose('Check now');
      expect(core.operations, ['doctor.check']);
      expect(core.asked.single['args'], isEmpty);
      expect(find.text('1 thing to fix'), findsOneWidget);
      expect(find.text('Checked at 2:05 PM'), findsOneWidget);
    });

    testWidgets('it goes to the vault, and unlocks it on its own page', (
      tester,
    ) async {
      final core = FalseCore();
      await _open(tester);
      await tester.choose('Go to the vault');
      expect(find.text('Create the vault…'), findsOneWidget);
      await core.tell(FalseCore.locked());
      await tester.choose('Integrations');
      await tester.choose('Unlock');
      expect(find.byType(FlowPage), findsOneWidget);
      await tester.enterText(find.byType(TextField), core.password);
      await tester.testTextInput.receiveAction(TextInputAction.done);
      await tester.pumpAndSettle();
      expect(find.text('Check now'), findsOneWidget);
    });

    testWidgets('a check tells how far it went, and can be stopped', (
      tester,
    ) async {
      final core = FalseCore(state: FalseCore.unlocked())
        ..report = all['five']!
        ..isSlowToCheck = true;
      await _open(tester);
      await tester.choose('Check now');
      await core.progress('acme\u202e', 3, 40);
      await tester.pumpAndSettle();
      expect(find.text(r'acme\u{202e}: repository 3 of 40'), findsOneWidget);
      // Another screen changes nothing of it.
      await tester.choose('Appearance');
      await core.progress('acme-corp', 4, 40);
      await tester.choose('Integrations');
      expect(find.text('acme-corp: repository 4 of 40'), findsOneWidget);
      await tester.choose('Stop');
      expect(core.operations.last, 'doctor.stop');
      expect(find.text('Check now'), findsOneWidget);
      expect(find.text('Checking…'), findsNothing);

      await tester.choose('Check now');
      core.release();
      await tester.pumpAndSettle();
      expect(find.text('1 thing to fix'), findsOneWidget);
    });

    testWidgets('the earlier result stays while another check fails', (
      tester,
    ) async {
      final core = FalseCore(state: FalseCore.unlocked())
        ..report = all['five']!;
      await _open(tester);
      await tester.choose('Check now');
      core.answers['doctor.check'] = {
        'error': {'code': 'failed', 'message': 'The words of the core.'},
      };
      await tester.choose('Check again');
      expect(find.text('The check did not end'), findsOneWidget);
      expect(find.text('Below is the earlier result.'), findsOneWidget);
      expect(find.text('1 thing to fix'), findsOneWidget);
      core.answers['doctor.check'] = {
        'result': {'planted': true},
      };
      await tester.choose('Try again');
      expect(find.text('The check did not end'), findsOneWidget);
      await tester.choose('Try again');
      expect(find.text('The check did not end'), findsNothing);
    });

    const readThen = 'The vault is locked. This is what was read then.';
    const mark = '1 thing to fix';

    testWidgets('a result stays when the vault locks, and says so', (
      tester,
    ) async {
      final core = FalseCore(state: FalseCore.unlocked())
        ..report = all['three']!;
      await _open(tester);
      await tester.choose('Check now');
      expect(find.text(readThen), findsNothing);
      await tester.choose('See how to fix it');
      await tester.choose('Identity provider');
      expect(find.text('Checked at 2:05 PM'), findsOneWidget);
      expect(find.text(readThen), findsNothing);
      await tester.tell(core, FalseCore.locked());
      expect(find.byType(ReadPage), findsOneWidget);
      expect(find.text('Identity provider'), findsWidgets);
      expect(find.text(readThen), findsOneWidget);
      await tester.key(LogicalKeyboardKey.escape);
      await tester.key(LogicalKeyboardKey.escape);

      expect(find.text('4 things to fix'), findsOneWidget);
      expect(find.text('Checked at 2:05 PM'), findsOneWidget);
      expect(find.text(readThen), findsOneWidget);
      expect(find.byType(SetupDiagram), findsOneWidget);
      await tester.choose('List');
      expect(find.byType(SetupList), findsOneWidget);
      // A broker that takes the place of another, or a core that ends, changes nothing of it.
      for (final state in ['starting', 'failed']) {
        await tester.tell(core, {'state': state});
        expect(find.text('4 things to fix'), findsOneWidget, reason: state);
        expect(find.text('Check again'), findsNothing, reason: state);
      }
      await tester.tell(core, FalseCore.unlocked());
      expect(find.text(readThen), findsNothing);
      expect(find.text('4 things to fix'), findsOneWidget);
      expect(core.operations, ['doctor.check']);
    });

    testWidgets('T-9: checking again unlocks first, only when it is asked', (
      tester,
    ) async {
      final core = FalseCore(state: FalseCore.unlocked())
        ..report = all['three']!;
      await _open(tester);
      await tester.choose('Check now');
      await tester.tell(core, FalseCore.locked());
      expect(find.byType(FlowPage), findsNothing);
      expect(core.operations, ['doctor.check']);

      await tester.choose('Check again');
      expect(find.byType(FlowPage), findsOneWidget);
      await tester.choose('Cancel');
      expect(core.operations, ['doctor.check', 'vault.unlock', 'cancel']);
      expect(find.text('4 things to fix'), findsOneWidget);
      // An unlock for something else checks nothing.
      await tester.tell(core, FalseCore.unlocked());
      expect(core.operations, hasLength(3));
      await tester.tell(core, FalseCore.locked());

      core
        ..report = all['five']!
        ..tellsLate = true;
      await tester.choose('Check again');
      await tester.confirm('wrong');
      expect(core.operations.last, 'again');
      await tester.confirm(core.password);
      expect(core.operations.last, 'doctor.check');
      expect(find.text(mark), findsOneWidget);
      expect(find.text(readThen), findsNothing);
      expect(find.text('The check did not end'), findsNothing);
    });

    testWidgets('a check ends with its reason when the vault locks', (
      tester,
    ) async {
      final core = FalseCore(state: FalseCore.unlocked())
        ..report = all['three']!;
      await _open(tester);
      const reason = 'The vault locked before the check ended.';
      for (final earlier in [findsNothing, findsOneWidget]) {
        core.isSlowToCheck = true;
        await tester.choose(
          earlier == findsNothing ? 'Check now' : 'Check again',
        );
        await tester.tell(core, FalseCore.locked());
        expect(core.operations.last, 'doctor.stop');
        expect(find.text('Checking…'), findsNothing);
        expect(find.text(reason), findsOneWidget);
        expect(find.text('Below is the earlier result.'), earlier);
        expect(find.text('4 things to fix'), earlier);
        // The answer that comes late is not shown.
        core.release();
        await tester.pumpAndSettle();
        expect(find.text(reason), findsOneWidget);
        await tester.choose('Try again');
        await tester.confirm(core.password);
        expect(find.text(reason), findsNothing);
        expect(find.text('4 things to fix'), findsOneWidget);
      }
    });

    for (final (name, state) in [
      ('is missing', {'state': 'missing'}),
      (
        'is another',
        {...FalseCore.locked(), 'vault': 'AgICAgICAgICAgICAgICAg'},
      ),
      ('cannot be used', {'state': 'unusable', 'code': 'unreadable'}),
    ]) {
      testWidgets('a result goes, with its pages, when the vault $name', (
        tester,
      ) async {
        final core = FalseCore(state: FalseCore.unlocked())
          ..report = all['five']!;
        await _open(tester);
        await tester.choose('Check now');
        await tester.choose('See how to fix it');
        await tester.tell(core, FalseCore.locked());
        await tester.tell(core, state);
        expect(find.byType(ReadPage, skipOffstage: false), findsNothing);
        expect(find.text(mark), findsNothing);
        await tester.tell(core, FalseCore.unlocked());
        expect(find.text(mark), findsNothing);
        expect(find.text('Check now'), findsOneWidget);
      });
    }

    testWidgets('a result of another day says which', (tester) async {
      final core = FalseCore(state: FalseCore.unlocked())
        ..report = {
          ...all['five']!,
          'checked': DateTime(2025, 3, 4, 14, 5).toUtc().toIso8601String(),
        };
      await _open(tester);
      await tester.choose('Check now');
      await tester.tell(core, FalseCore.locked());
      expect(find.text('Checked on Tue, Mar 4 at 2:05 PM'), findsOneWidget);
    });

    testWidgets('the focus never goes back to the menu by itself', (
      tester,
    ) async {
      final core = FalseCore(state: FalseCore.locked())..report = all['five']!;
      await _open(tester);
      // Tab goes through the menu first, so all of it had the focus before.
      await tester.pressByKey('Unlock');
      await tester.confirm(core.password);
      expect(tester.focused, 'Check now');
      core.isSlowToCheck = true;
      await tester.key(LogicalKeyboardKey.enter);
      expect(tester.focused, 'Stop');
      await tester.tell(core, FalseCore.locked());
      expect(tester.focused, 'Try again');
      core.release();
      await tester.key(LogicalKeyboardKey.enter);
      await tester.confirm(core.password);
      expect(tester.focused, 'Check again');

      // The button of the menu that locks goes away too.
      await tester.pressByKey('Lock');
      await tester.tell(core, FalseCore.locked());
      expect(tester.focused, 'Check again');
      await tester.tell(core, {'state': 'missing'});
      expect(tester.focused, 'Go to the vault');
    });

    testWidgets('a focus that has to move does not scroll the screen', (
      tester,
    ) async {
      FalseCore(state: FalseCore.unlocked()).report = all['five']!;
      await _open(tester, size: const Size(1080, 720));
      await tester.choose('Check now');
      while (!tester.focused.startsWith('Firestore')) {
        await tester.key(LogicalKeyboardKey.tab);
      }
      await tester.ensureVisible(find.text('List'));
      await tester.pumpAndSettle();
      final before = tester.getTopLeft(find.text('List'));
      await tester.tap(find.text('List'));
      await tester.pumpAndSettle();
      expect(tester.getTopLeft(find.text('List')), before);
      final focus = FocusManager.instance.primaryFocus!;
      expect(tester.focused, isNot('Appearance'));
      expect(focus.rect.left, greaterThan(236));
      expect(focus.rect.top, inInclusiveRange(0, 720));
    });

    testWidgets('without the keyboard, nothing gets the focus', (tester) async {
      final core = FalseCore(state: FalseCore.unlocked())
        ..report = all['five']!;
      await _open(tester);
      await tester.choose('Check now');
      await tester.tell(core, FalseCore.locked());
      await tester.tell(core, {'state': 'missing'});
      expect(FocusManager.instance.primaryFocus, isA<FocusScopeNode>());
    });

    testWidgets('the focus stays in the page of a unit when the vault locks', (
      tester,
    ) async {
      final core = FalseCore(state: FalseCore.unlocked())
        ..report = all['five']!;
      await _open(tester);
      await tester.choose('Check now');
      await tester.pressByKey('See how to fix it');
      while (!tester.focused.startsWith('Copy')) {
        await tester.key(LogicalKeyboardKey.tab);
      }
      final copy = FocusManager.instance.primaryFocus;
      await tester.tell(core, FalseCore.locked());
      expect(FocusManager.instance.primaryFocus, copy);
      await tester.tell(core, FalseCore.unlocked());
      await tester.pressByKey('Lock');
      expect(find.byType(ReadPage), findsOneWidget);
      expect(
        find.descendant(
          of: find.byElementPredicate(
            (element) => element == FocusManager.instance.primaryFocus!.context,
          ),
          matching: find.byIcon(Symbols.arrowBack),
        ),
        findsOneWidget,
      );
    });

    testWidgets('with nothing connected it says so, and shows no diagram', (
      tester,
    ) async {
      FalseCore(state: FalseCore.unlocked()).report = all['nothing']!;
      await _open(tester);
      await tester.choose('Check now');
      expect(find.text('Nothing is connected yet'), findsOneWidget);
      expect(find.byType(SetupDiagram), findsNothing);
      expect(find.byType(SetupList), findsNothing);
    });

    testWidgets('the choice of diagram or list is kept', (tester) async {
      final core = FalseCore(state: FalseCore.unlocked())
        ..report = all['five']!;
      await _open(tester);
      await tester.choose('Check now');
      expect(find.byType(SetupDiagram), findsOneWidget);
      expect(core.look, isNull);
      await tester.choose('List');
      expect(find.byType(SetupList), findsOneWidget);
      expect(Look.read(core.look).view, SetupView.list);
      await tester.choose('Diagram');
      expect(Look.read(core.look).view, SetupView.diagram);
    });

    testWidgets('where the diagram does not fit, the list comes first', (
      tester,
    ) async {
      FalseCore(state: FalseCore.unlocked()).report = all['three']!;
      await _open(tester, size: const Size(760, 560));
      await tester.choose('Check now');
      expect(find.byType(SetupList), findsOneWidget);
      await tester.choose('Diagram');
      expect(find.byType(SetupDiagram), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    for (final name in ['five', 'three', 'two hundred', 'without Google']) {
      testWidgets('the list has all that the diagram has: $name', (
        tester,
      ) async {
        FalseCore(state: FalseCore.unlocked()).report = all[name]!;
        await _open(tester);
        await tester.choose('Check now');
        final units = _setup(all[name]!).units;
        for (final view in ['Diagram', 'List']) {
          await tester.choose(view);
          final type = view == 'List' ? SetupList : SetupDiagram;
          for (final lens in ["A run's path", 'Credentials', 'Problems']) {
            await tester.choose(lens);
            final buttons = find.descendant(
              of: find.byType(type),
              matching: find.byWidgetPredicate(
                (widget) => widget is ButtonStyleButton,
              ),
            );
            final hasMore =
                view == 'List' &&
                find.text('Show every repository').evaluate().isNotEmpty;
            expect(buttons, findsNWidgets(units.length + (hasMore ? 1 : 0)));
          }
        }
      });
    }

    testWidgets('the list can show every repository', (tester) async {
      FalseCore(state: FalseCore.unlocked()).report = all['two hundred']!;
      await _open(tester);
      await tester.choose('Check now');
      await tester.choose('List');
      expect(_path('service-077'), findsNothing);
      await tester.choose('Show every repository');
      expect(_path('service-077'), findsOneWidget);
      await tester.choose('service-077');
      expect(find.byType(ReadPage), findsOneWidget);
    });

    testWidgets('the page of a unit says what, where, why and how', (
      tester,
    ) async {
      final copied = <Object?>[];
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        (call) async {
          if (call.method == 'Clipboard.setData') copied.add(call.arguments);
          return null;
        },
      );
      FalseCore(state: FalseCore.unlocked()).report = all['a key']!;
      await _open(tester);
      await tester.choose('Check now');
      await tester.choose('See how to fix it');
      final found = _setup(all['a key']!).toFix.single.$2.finding;
      expect(_path('Google still accepts keys'), findsOneWidget);
      expect(_path('No run fails.'), findsOneWidget);
      expect(_path('credentials.md#removing-a-key'), findsOneWidget);
      await tester.choose('Copy the command');
      expect(copied, [
        {'text': found.command},
      ]);
      expect(find.text('Copied'), findsOneWidget);
      expect(find.text('Cancel'), findsNothing);
      await tester.key(LogicalKeyboardKey.escape);
      expect(find.byType(ReadPage), findsNothing);
    });

    testWidgets('a check that is good only in some places is not called good', (
      tester,
    ) async {
      FalseCore(state: FalseCore.unlocked()).report = all['three']!;
      await _open(tester);
      await tester.choose('Check now');
      await tester.choose('See how to fix it');
      expect(_path('Secrets that every run needs'), findsOneWidget);
      expect(_path('Variables that every run needs'), findsOneWidget);
    });

    testWidgets('the diagram works by the keyboard alone', (tester) async {
      FalseCore(state: FalseCore.unlocked()).report = all['five']!;
      await _open(tester);
      await tester.choose('Check now');
      while (tester.focused != 'Credentials') {
        await tester.key(LogicalKeyboardKey.tab);
      }
      final order = <String>[];
      for (var unit = 0; unit < 14; unit += 1) {
        await tester.key(LogicalKeyboardKey.tab);
        order.add(tester.focused);
      }
      expect(order, [
        'billing 1 problem',
        'website 1 warning',
        '2 up to date Good',
        'handbook Nothing to check',
        "Operator's access Good",
        "Codeman's App Good",
        'Secrets and variables Good',
        'Organization settings Good',
        'Identity provider Good',
        'Service account 1 without an answer',
        'Firestore 1 warning',
        "Operator's keys Good",
        'Account Good',
        'Account 1 without an answer',
      ]);
      await tester.key(LogicalKeyboardKey.arrowUp);
      await tester.key(LogicalKeyboardKey.arrowUp);
      await tester.key(LogicalKeyboardKey.arrowUp);
      expect(tester.focused, startsWith('Firestore'));
      await tester.key(LogicalKeyboardKey.arrowLeft);
      expect(tester.focused, startsWith('Organization settings'));
      await tester.key(LogicalKeyboardKey.enter);
      expect(find.byType(ReadPage), findsOneWidget);
      await tester.key(LogicalKeyboardKey.escape);
      expect(tester.focused, startsWith('Organization settings'));
    });

    testWidgets('by the keyboard, the focus stays on the check', (
      tester,
    ) async {
      final core = FalseCore(state: FalseCore.unlocked())
        ..report = all['one']!
        ..isSlowToCheck = true;
      await _open(tester);
      while (tester.focused != 'Check now') {
        await tester.key(LogicalKeyboardKey.tab);
      }
      await tester.key(LogicalKeyboardKey.enter);
      expect(tester.focused, 'Stop');
      core.release();
      await tester.pumpAndSettle();
      expect(tester.focused, 'Check again');
    });

    testWidgets('a screen reader goes block by block', (tester) async {
      final semantics = tester.ensureSemantics();
      FalseCore(state: FalseCore.unlocked()).report = all['five']!;
      await _open(tester);
      await tester.choose('Check now');
      final read = [
        for (final data
            in tester.semantics.simulatedAccessibilityTraversal().map(
              (node) => node.getSemanticsData(),
            ))
          '${data.label.replaceAll('\n', ' ')}|${data.hint}',
      ];
      int at(String start) => read.indexWhere((line) => line.startsWith(start));
      final wanted = [
        for (final start in [
          '1 thing to fix',
          'Start here',
          'See how to fix it',
          'GitHub',
          'billing 1 problem',
          'handbook',
          "Codeman's App",
          'Organization settings',
          'Google Cloud',
          'Identity provider',
          'Firestore',
          'OpenRouter',
        ])
          at(start),
      ];
      expect(wanted, isNot(contains(-1)), reason: read.join('\n'));
      expect(wanted, [...wanted]..sort(), reason: read.join('\n'));
      expect(
        read[at('Secrets and variables')],
        'Secrets and variables Good|It depends on: Identity provider, OpenRouter: Account, Runpod: Account',
      );
      await expectLater(tester, meetsGuideline(labeledTapTargetGuideline));
      await expectLater(tester, meetsGuideline(iOSTapTargetGuideline));
      semantics.dispose();
    });
  });
}

import 'dart:io';

import 'package:codeman/core.dart';
import 'package:codeman/vault_window.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

const _channel = MethodChannel('codeman/core');

void main() {
  late List<String> asked;
  late Object? first;
  late bool locks;

  setUp(() {
    asked = [];
    first = {'state': 'starting', 'problem': null};
    locks = true;
    TestWidgetsFlutterBinding.ensureInitialized();
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(_channel, (call) async {
          asked.add(call.method);
          return call.method == 'state' ? first : locks;
        });
  });

  /// What the native side does when the core tells a state.
  Future<void> tell(Object? state) => TestDefaultBinaryMessengerBinding
      .instance
      .defaultBinaryMessenger
      .handlePlatformMessage(
        _channel.name,
        _channel.codec.encodeMethodCall(MethodCall('state', state)),
        (_) {},
      );

  Future<Core> open(WidgetTester tester) async {
    final core = Core();
    addTearDown(core.dispose);
    await core.begin();
    await tester.pumpWidget(VaultWindow(core: core));
    return core;
  }

  testWidgets('the window shows each state, and its reason', (tester) async {
    await open(tester);
    expect(find.text('Starting…'), findsOneWidget);
    for (final status in VaultStatus.values) {
      await tell({'state': status.name, 'problem': 'A reason.'});
      await tester.pump();
      expect(find.text(textsOf(status).title), findsOneWidget);
      expect(find.text('A reason.'), findsOneWidget);
      expect(
        find.text('Lock'),
        status == VaultStatus.unlocked ? findsOneWidget : findsNothing,
      );
    }
  });

  testWidgets('T-12: the button locks the vault, by mouse and by keyboard', (
    tester,
  ) async {
    first = {'state': 'unlocked', 'problem': null};
    await open(tester);
    await tester.tap(find.text('Lock'));
    await tester.pump();
    await tester.sendKeyEvent(LogicalKeyboardKey.tab);
    await tester.pump();
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pump();
    expect(asked, ['state', 'lock', 'lock']);
    expect(find.textContaining('did not lock'), findsNothing);
    locks = false;
    await tester.tap(find.text('Lock'));
    await tester.pump();
    expect(find.textContaining('did not lock'), findsOneWidget);
    await tell({'state': 'locked', 'problem': null});
    await tester.pump();
    expect(find.text('Lock'), findsNothing);
  });

  testWidgets('T-9: no message makes the window ask for anything', (
    tester,
  ) async {
    await open(tester);
    for (final status in VaultStatus.values) {
      await tell({'state': status.name, 'problem': null});
      await tester.pump();
      expect(find.byType(EditableText), findsNothing);
    }
    expect(asked, ['state']);
  });

  test('a state that is not one is a failure, and never a locked vault', () {
    for (final wrong in [
      null,
      'locked',
      <String, Object?>{'state': 'locked'},
      {'state': 'planted', 'problem': null},
      {'state': 1, 'problem': null},
    ]) {
      expect(VaultState.read(wrong).status, VaultStatus.failed);
    }
  });

  test('a state that came while the first was asked for is kept', () async {
    first = {'state': 'locked', 'problem': null};
    final core = Core();
    final begun = core.begin();
    await tell({'state': 'unlocked', 'problem': null});
    await begun;
    expect(core.value.status, VaultStatus.unlocked);
    core.dispose();
  });

  test('T-10: the app declares no link, document, service or script', () {
    final info = File('macos/Runner/Info.plist').readAsStringSync();
    for (final key in [
      'CFBundleURLTypes',
      'CFBundleDocumentTypes',
      'UTExportedTypeDeclarations',
      'UTImportedTypeDeclarations',
      'NSServices',
      'NSAppleScriptEnabled',
      'OSAScriptingDefinition',
      'NSUserActivityTypes',
    ]) {
      expect(info, isNot(contains(key)));
    }
  });
}

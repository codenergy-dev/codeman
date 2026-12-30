import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:codeman/app.dart';
import 'package:codeman/catalogue.dart';
import 'package:codeman/core.dart';
import 'package:codeman/look.dart';
import 'package:codeman/report.dart';
import 'package:codeman/request.dart';
import 'package:codeman/sentences.dart';
import 'package:codeman/setup.dart';
import 'package:codeman/sha256.dart';
import 'package:codeman/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../test/support/false_report.dart';

// Walks every page of the app, in a real window with the system's accessibility on. Only
// scripts/app-accessibility.ts builds it, in a copy of the app. See
// docs/operator/mac-app-build.md#walk-the-app-with-the-accessibility-on.

const _password = 'an invented password of tests';
const _another = 'another invented password';

final _log = File(Platform.environment['CODEMAN_WALK_LOG']!);
var _hasFailed = false;

/// Each line is on the disk before what comes next, which may crash.
void _say(String line) =>
    _log.writeAsStringSync('$line\n', mode: FileMode.append, flush: true);

void _fail(Object error, StackTrace? stack) {
  _hasFailed = true;
  final at = '$stack'.split('\n').take(6).join(' | ');
  _say('ERROR $error $at');
}

/// A core with no vault, broker or key: any password is right but the ones that start with `wrong`.
class _FalseCore extends Core {
  static const _vault = 'AQEBAQEBAQEBAQEBAQEBAQ';

  Json report = const {};
  Completer<Answer>? _checking;
  String? _operation;
  var _requests = 0;

  void tell(String state) => value = VaultState.read({
    'state': state,
    if (state != 'missing') 'vault': _vault,
    if (state == 'unlocked')
      'locks-at': DateTime.now()
          .add(const Duration(minutes: 15))
          .toUtc()
          .toIso8601String(),
  });

  NeedsProof _request() {
    _requests += 1;
    return NeedsProof(
      textOf(
        utf8.encode(
          jsonEncode([
            ['vault', _vault],
            ['request', textOf(List.filled(32, _requests))],
            ['operation', _operation],
            ['class', 'write'],
            ['expires', '2026-12-30T17:19:00Z'],
            if (_operation == 'vault.change-password') ...[
              ['arg.kdf-memory', '524288'],
              ['arg.kdf-passes', '3'],
              ['arg.kdf-lanes', '4'],
              ['arg.kdf-salt', textOf(List.filled(16, 7))],
              for (final key in ['wrap-key', 'proof-key']) ...[
                ['arg.$key.length', '43'],
                ['arg.$key.sha256', textOf(sha256(utf8.encode(key)))],
              ],
            ],
          ]),
        ),
      ),
    );
  }

  @override
  Future<void> keepLook(String look) async {}

  @override
  Future<Answer> ask(
    String operation, [
    Map<String, Object> args = const {},
    ValueChanged<CheckProgress>? onProgress,
  ]) async {
    await _wait(200);
    switch (operation) {
      case 'vault.create' || 'vault.lock':
        tell('locked');
      case 'vault.reset':
        tell('missing');
        return const Done({'path': '/invented/vault.json.old'});
      case 'vault.unlock' || 'vault.change-password':
        _operation = operation;
        return _request();
      case 'again':
        return _request();
      case 'confirm':
        if ('${args['password']}'.startsWith('wrong')) {
          return const Refused('not-confirmed');
        }
        tell('unlocked');
      case 'doctor.check':
        final checking = _checking = Completer<Answer>();
        unawaited(_read(checking, onProgress!));
        return checking.future;
      case 'doctor.stop':
        _checking!.complete(const Refused('stopped'));
    }
    return const Done({});
  }

  Future<void> _read(
    Completer<Answer> checking,
    ValueChanged<CheckProgress> onProgress,
  ) async {
    for (var repository = 1; repository <= 8; repository += 1) {
      onProgress(CheckProgress('acme-corp', repository, 8));
      await _wait(120);
      if (checking.isCompleted) return;
    }
    checking.complete(Done(report));
  }
}

Future<void> _wait([int milliseconds = 500]) =>
    Future<void>.delayed(Duration(milliseconds: milliseconds));

/// Every widget that is shown, with those of the last page at the end.
List<Element> _shown() {
  final all = <Element>[];
  void visit(Element element) {
    if (element.widget case Offstage(offstage: true)) return;
    all.add(element);
    element.visitChildren(visit);
  }

  WidgetsBinding.instance.rootElement!.visitChildren(visit);
  return all;
}

bool _has(Element element, bool Function(Widget widget) test) {
  var has = false;
  void visit(Element child) {
    has = has || test(child.widget);
    if (!has) child.visitChildren(visit);
  }

  element.visitChildren(visit);
  return has;
}

Future<void> _pressWhere(String name, bool Function(Widget) test) async {
  _say('press $name');
  final button = _shown().lastWhere(
    (element) => element.widget is ButtonStyleButton && _has(element, test),
    orElse: () => throw StateError('no button "$name"'),
  );
  final press = (button.widget as ButtonStyleButton).onPressed;
  if (press == null) throw StateError('"$name" cannot be pressed');
  press();
  await _wait();
}

Future<void> _press(String text) => _pressWhere(
  text,
  (widget) => widget is Text && widget.data?.replaceAll('\u200b', '') == text,
);

Future<void> _back() => _pressWhere(
  'the arrow back',
  (widget) => widget is Icon && widget.icon == Symbols.arrowBack,
);

/// Types in one of the last [of] fields, a letter at a time.
Future<void> _type(String text, {int index = 0, int of = 1}) async {
  final fields = _shown()
      .whereType<StatefulElement>()
      .map((element) => element.state)
      .whereType<EditableTextState>()
      .toList();
  final field = fields[fields.length - of + index];
  field.widget.focusNode.requestFocus();
  await _wait(200);
  for (var length = 1; length <= text.length; length += 1) {
    field.userUpdateTextEditingValue(
      TextEditingValue(
        text: text.substring(0, length),
        selection: TextSelection.collapsed(offset: length),
      ),
      SelectionChangedCause.keyboard,
    );
    await _wait(8);
  }
  await _wait(150);
}

Future<void> _typeBoth(String first, String second) async {
  await _type(first, of: 2);
  await _type(second, index: 1, of: 2);
}

Future<void> _walkVault() async {
  await _press('Integrations');
  await _press('Go to the vault');
  await _press('Create the vault…');
  await _type(_password, of: 2);
  await _back();
  await _press('Create the vault…');
  await _typeBoth(_password, _another);
  await _press('Create the vault');
  await _type(_password, index: 1, of: 2);
  await _press('Create the vault');

  await _press('Unlock');
  await _type(_password);
  await _press('Cancel');
  await _press('Unlock');
  await _type('wrong password');
  await _press('Unlock');
  await _type(_password);
  await _press('Unlock');

  await _press('Change password…');
  await _typeBoth(_another, _another);
  await _press('Continue');
  await _type(_password);
  await _back();
  await _typeBoth(_another, _another);
  await _press('Continue');
  await _type(_password);
  await _press('Confirm');

  // The vault locks under a page with a password.
  await _press('Change password…');
  await _typeBoth(_another, _another);
  await _press('Continue');
  await _type(_password);
  await _press('Lock');
}

Future<void> _walkIntegrations(_FalseCore core) async {
  await _press('Integrations');
  await _press('Unlock');
  await _type(_password);
  await _press('Unlock');

  core.report = five();
  await _press('Check now');
  await _press('Stop');
  await _press('Check now');
  await _wait(1500);
  for (final view in ['List', 'Diagram']) {
    await _press(view);
    for (final lens in ["A run's path", 'Credentials', 'Problems']) {
      await _press(lens);
    }
  }
  await _press('See how to fix it');
  await _back();
  for (final unit in Setup.of(Report.read(core.report)).units) {
    await _press(unit.name.english);
    await _back();
  }

  core.report = twoHundred();
  await _press('Check again');
  await _wait(1500);
  await _press('List');
  await _press('Show every repository');
  await _press('Diagram');

  // Another screen while a check goes on, and other words and colors.
  core.report = threeOrganizations();
  await _press('Check again');
  await _press('Appearance');
  await _press('Português (Brasil)');
  await _press('Escuro');
  await _press('Integrações');
  await _wait(1500);
  await _press('Aparência');
  await _press('English');
  await _press('Integrations');

  // The vault locks under the page of a unit, then under a check. The result stays.
  await _press('See how to fix it');
  core.tell('locked');
  await _wait();
  await _back();
  await _press('Check again');
  await _type(_password);
  await _press('Unlock');
  core.tell('locked');
  await _wait();
  await _press('Try again');
  await _type(_password);
  await _press('Unlock');
  await _wait(1500);

  // The vault is gone under a page, and the result with it.
  await _press('See how to fix it');
  core.tell('missing');
  await _wait();
  core
    ..tell('unlocked')
    ..report = nothingConnected();
  await _wait();
  await _press('Check now');
  await _wait(1500);
}

Future<void> _walkReset() async {
  await _press('Vault');
  await _press('Lock');
  await _press('Set the vault aside…');
  await _type('reset');
  await _press('Set it aside');
  await _wait();
}

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  FlutterError.onError = (details) => _fail(details.exception, details.stack);
  final core = _FalseCore()..tell('missing');
  runApp(
    CodemanApp(
      core: core,
      sentences: await Sentences.load(),
      catalogue: await Catalogue.load(),
      look: const Look(language: Language.english),
    ),
  );
  // The memory that a dead widget had is soon another's, as in a long use.
  final kept = <Object>[];
  final churn = Timer.periodic(const Duration(milliseconds: 100), (_) {
    kept
      ..clear()
      ..addAll(List.generate(50000, (index) => [index]));
  });
  try {
    // The window turns the accessibility on a second after it opens.
    await _wait(2500);
    if (!WidgetsBinding.instance.semanticsEnabled) {
      throw StateError('the accessibility is not on');
    }
    await _walkVault();
    await _walkIntegrations(core);
    await _walkReset();
  } catch (error, stack) {
    _fail(error, stack);
  }
  churn.cancel();
  if (!_hasFailed) _say('END');
  exit(_hasFailed ? 1 : 0);
}

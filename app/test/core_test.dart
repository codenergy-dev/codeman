import 'dart:convert';

import 'package:codeman/core.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'support/false_core.dart';

void main() {
  test('a state that is not one is a failure, and never a locked vault', () {
    for (final wrong in [
      null,
      'locked',
      <String, Object?>{},
      {'state': 'planted'},
      {'state': 1},
    ]) {
      expect(VaultState.read(wrong).status, VaultStatus.failed);
    }
    final read = VaultState.read(FalseCore.unlocked());
    expect(read.status, VaultStatus.unlocked);
    expect(read.locksAt!.isAtSameMomentAs(FalseCore.locksAt), isTrue);
  });

  test('a state that came while the first was asked for is kept', () async {
    final false_ = FalseCore(state: FalseCore.locked());
    final core = Core();
    final begun = core.begin();
    await false_.tell(FalseCore.unlocked());
    await begun;
    expect(core.value.status, VaultStatus.unlocked);
    core.dispose();
  });

  test('each answer goes to what asked for it', () async {
    final false_ = FalseCore(state: FalseCore.locked());
    final (core, _) = await begun();
    false_.answers['vault.create'] = {
      'error': {'code': 'exists', 'message': 'A text.', 'wait': 4},
    };
    final answers = await Future.wait([
      core.ask('vault.create'),
      core.ask('vault.unlock'),
      core.ask('cancel'),
    ]);
    expect(
      answers[0],
      isA<Refused>()
          .having((one) => one.code, 'code', 'exists')
          .having((one) => one.message, 'message', 'A text.')
          .having((one) => one.wait, 'wait', 4),
    );
    expect((answers[1] as NeedsProof).bytes, isNotNull);
    expect(answers[2], isA<Done>());
    core.dispose();
  });

  test(
    'without a core, or with an answer in no known form, it is refused',
    () async {
      final false_ = FalseCore()..isRunning = false;
      final (core, _) = await begun();
      expect(
        await core.ask('vault.lock'),
        isA<Refused>().having((one) => one.code, 'code', 'unanswered'),
      );
      false_
        ..isRunning = true
        ..answers['vault.lock'] = {'planted': 1};
      expect(
        await core.ask('vault.lock'),
        isA<Refused>().having((one) => one.code, 'code', 'bad-message'),
      );
      core.dispose();
    },
  );

  test('when the core ends, nothing goes on waiting', () async {
    final false_ = FalseCore()..isSlow = true;
    final (core, _) = await begun();
    final answer = core.ask('confirm', {'request': '', 'password': 'x'});
    await false_.tell({'state': 'failed', 'code': 'core-ended'});
    expect(
      await answer,
      isA<Refused>().having((one) => one.code, 'code', 'unanswered'),
    );
    core.dispose();
  });

  test(
    'P-13: the line that has a password is erased once it is sent',
    () async {
      TestWidgetsFlutterBinding.ensureInitialized();
      final channel = _Recording();
      final core = Core(channel);
      core.ask('confirm', {'request': 'AAAA', 'password': 'planted'}).ignore();
      expect(utf8.decode(channel.line), contains('planted'));
      await pumpEventQueue();
      expect(channel.line, everyElement(0));
      core.dispose();
    },
  );
}

/// Keeps the very bytes that it was given.
class _Recording extends MethodChannel {
  _Recording() : super('codeman/recording');

  late Uint8List line;

  @override
  Future<T?> invokeMethod<T>(String method, [Object? arguments]) async {
    line = arguments! as Uint8List;
    return true as T;
  }
}

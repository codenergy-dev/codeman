import 'dart:convert';

import 'package:codeman/core.dart';
import 'package:codeman/request.dart';
import 'package:codeman/sha256.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

/// A core that lives in the tests: it speaks as `src/operator/app/child.ts` does, over the channel
/// of the native side, and has no vault, broker or key.
class FalseCore {
  FalseCore({
    Map<String, Object?> state = const {'state': 'missing'},
    this.look,
    this.isDevelopment = false,
  }) : _state = state {
    TestWidgetsFlutterBinding.ensureInitialized();
    _messenger.setMockMethodCallHandler(_channel, (call) async {
      switch (call.method) {
        case 'begin':
          return {
            'state': _line({'state': _state}),
            'look': look,
            'development': isDevelopment,
          };
        case 'keep-look':
          look = call.arguments as String;
          return null;
        case 'send':
          final line = call.arguments as Uint8List;
          final message = jsonDecode(utf8.decode(line)) as Map<String, Object?>;
          asked.add(message);
          if (!isRunning) return false;
          _answer(message);
          return true;
      }
      return null;
    });
  }

  static const vault = 'AQEBAQEBAQEBAQEBAQEBAQ';
  static final locksAt = DateTime(2026, 12, 30, 14, 32);
  static const _channel = MethodChannel('codeman/core');

  static TestDefaultBinaryMessenger get _messenger =>
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;

  String? look;
  final bool isDevelopment;

  /// Every line that the window sent.
  final List<Map<String, Object?>> asked = [];
  List<Object?> get operations => [for (final line in asked) line['op']];

  /// Whether there is a core to take a line.
  bool isRunning = true;

  /// What the next password of the person must be.
  String password = 'right password of the tests';

  /// Changes the next request, to try what the window does with a wrong one.
  List<List<String>> Function(List<List<String>> pairs)? tamper;

  /// Gives an answer in the place of the usual one, for some operation.
  final Map<String, Map<String, Object?>> answers = {};

  /// While this is true, a confirmation gets no answer.
  bool isSlow = false;

  /// While this is true, a new vault gets no answer. The test tells its state.
  bool isSlowToCreate = false;

  /// While this is true, the answer of a confirmation comes before the state that it changed.
  bool tellsLate = false;

  /// While this is true, an unlock gets no request.
  bool isSlowToAsk = false;
  void Function()? _held;

  /// What a check gives: see `false_report.dart`.
  Map<String, Object?> report = const {};

  /// While this is true, a check goes on until it is stopped or released.
  bool isSlowToCheck = false;
  Object? _checking;

  Map<String, Object?> _state;
  Map<String, Object?>? _waiting;
  int _wrong = 0;
  int _requests = 0;

  static Map<String, Object?> locked() => {'state': 'locked', 'vault': vault};
  static Map<String, Object?> unlocked() => {
    'state': 'unlocked',
    'vault': vault,
    'locks-at': locksAt.toUtc().toIso8601String(),
  };

  /// Tells a state, as the core does by itself.
  Future<void> tell(Map<String, Object?> state) {
    _state = state;
    return _tell({'state': state});
  }

  /// Tells how far the check that runs went.
  Future<void> progress(String organization, int repository, int of) => _tell({
    'id': _checking,
    'progress': {
      'organization': {'untrusted': organization},
      'repository': repository,
      'of': of,
    },
  });

  /// Lets a held confirmation or check go on.
  void release() {
    isSlow = false;
    isSlowToCheck = false;
    _held?.call();
    _held = null;
  }

  Uint8List _line(Map<String, Object?> message) =>
      utf8.encode(jsonEncode({'v': 1, ...message}));

  Future<void> _tell(Map<String, Object?> message) =>
      _messenger.handlePlatformMessage(
        _channel.name,
        _channel.codec.encodeMethodCall(MethodCall('line', _line(message))),
        (_) {},
      );

  void _answer(Map<String, Object?> message) {
    final args = message['args']! as Map<String, Object?>;
    void reply(Map<String, Object?> body) =>
        _tell({'id': message['id'], ...body});
    final operation = message['op']! as String;
    final given = answers.remove(operation);
    if (given != null) return reply(given);
    switch (operation) {
      case 'vault.lock':
        tell(locked());
        reply({'result': <String, Object?>{}});
      case 'vault.create':
        if (_refusesNew(args, reply)) return;
        password = args['password']! as String;
        if (isSlowToCreate) {
          _held = () => reply({'result': <String, Object?>{}});
          return;
        }
        tell(locked());
        reply({'result': <String, Object?>{}});
      case 'vault.reset':
        tell({'state': 'missing'});
        reply({
          'result': {
            'path': '/Users/person/Library/Containers/dev.codenergy.codeman/Data/Library/Application Support/Codeman/vault.json.old-20261230T170405Z',
          },
        });
      case 'vault.unlock':
        _waiting = {'op': operation};
        void ask() => reply({'request': _request()});
        isSlowToAsk ? _held = ask : ask();
      case 'vault.change-password':
        if (_refusesNew(args, reply)) return;
        _waiting = {'op': operation, 'next': args['password']};
        reply({'request': _request()});
      case 'doctor.check':
        if (_state['state'] != 'unlocked') {
          return reply({
            'error': {'code': 'locked', 'message': 'The vault is locked.'},
          });
        }
        if (!isSlowToCheck) return reply({'result': report});
        _checking = message['id'];
        _held = () => reply({'result': report});
      case 'doctor.stop':
        _tell({
          'id': _checking,
          'error': {'code': 'stopped', 'message': 'The check was stopped.'},
        });
        reply({'result': <String, Object?>{}});
      case 'again':
        reply({'request': _request()});
      case 'cancel':
        _waiting = null;
        reply({'result': <String, Object?>{}});
      case 'confirm':
        if (isSlow) {
          _held = () => _confirm(args, reply);
        } else {
          _confirm(args, reply);
        }
    }
  }

  bool _refusesNew(
    Map<String, Object?> args,
    void Function(Map<String, Object?>) reply,
  ) {
    final length = (args['password']! as String).runes.length;
    final code = length < 8
        ? 'too-short'
        : length < 15 && args['accepts-short'] != true
        ? 'short-password'
        : null;
    if (code == null) return false;
    reply({
      'error': {'code': code, 'message': 'The words of the core.'},
    });
    return true;
  }

  void _confirm(
    Map<String, Object?> args,
    void Function(Map<String, Object?>) reply,
  ) {
    if (args['password'] != password) {
      _wrong += 1;
      return reply({
        'error': {
          'code': 'not-confirmed',
          'message': 'The proof is wrong.',
          if (_wrong > 2) 'wait': 1 << (_wrong - 3),
        },
      });
    }
    _wrong = 0;
    if (_waiting?['next'] case final String next) password = next;
    _waiting = null;
    _state = unlocked();
    if (!tellsLate) tell(_state);
    reply({
      'result': {'generation': 1, 'older': false},
    });
    if (tellsLate) tell(_state);
  }

  String _request() {
    final operation = _waiting!['op']! as String;
    _requests += 1;
    var pairs = [
      ['vault', vault],
      ['request', textOf(List.filled(32, _requests))],
      ['operation', operation],
      ['class', 'write'],
      ['expires', '2026-12-30T17:19:00Z'],
      if (operation == 'vault.change-password') ...[
        ['arg.kdf-memory', '524288'],
        ['arg.kdf-passes', '3'],
        ['arg.kdf-lanes', '4'],
        ['arg.kdf-salt', textOf(List.filled(16, 7))],
        for (final name in ['wrap-key', 'proof-key']) ...[
          ['arg.$name.length', '43'],
          ['arg.$name.sha256', textOf(sha256(utf8.encode(name)))],
        ],
      ],
    ];
    pairs = tamper?.call(pairs) ?? pairs;
    return textOf(utf8.encode(jsonEncode(pairs)));
  }
}

/// The last thing that a password was sent for, without the state of the core.
extension Passwords on FalseCore {
  Iterable<Object?> get passwords => asked
      .map((line) => (line['args']! as Map<String, Object?>)['password'])
      .nonNulls;
}

/// The core of the app, over a [FalseCore].
Future<(Core, String?)> begun() async {
  final core = Core();
  return (core, await core.begin());
}

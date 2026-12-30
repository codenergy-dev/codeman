import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import 'report.dart';
import 'request.dart';

/// What the vault is, as the core of Codeman tells it.
enum VaultStatus {
  /// No broker answered yet, or one is taking the place of another.
  starting,
  missing,
  locked,
  unlocked,

  /// The file is there, and cannot be used.
  unusable,

  /// The core itself does not run.
  failed,
}

/// The state of the vault, with a reason when something is wrong.
@immutable
class VaultState {
  const VaultState(
    this.status, {
    this.vault,
    this.locksAt,
    this.code,
    this.problem,
  });

  /// Reads the `state` of a line. Anything else than a state is shown as a failure, and never as a
  /// vault that is locked.
  factory VaultState.read(Object? message) {
    if (message is Map<String, Object?>) {
      final status = VaultStatus.values.asNameMap()[message['state']];
      if (status != null) {
        String? text(String name) => switch (message[name]) {
          final String text => text,
          _ => null,
        };
        return VaultState(
          status,
          vault: text('vault'),
          locksAt: DateTime.tryParse(text('locks-at') ?? ''),
          code: text('code'),
          problem: text('problem'),
        );
      }
    }
    return const VaultState(VaultStatus.failed, code: 'not-understood');
  }

  final VaultStatus status;

  /// The vault's ID, which every request for a proof must have.
  final String? vault;

  /// When it locks if the person confirms nothing else.
  final DateTime? locksAt;

  /// Why it cannot be used, for the app to say in its language.
  final String? code;

  /// The same, in English and with more detail.
  final String? problem;

  @override
  bool operator ==(Object other) =>
      other is VaultState &&
      other.status == status &&
      other.vault == vault &&
      other.locksAt == locksAt &&
      other.code == code &&
      other.problem == problem;

  @override
  int get hashCode => Object.hash(status, vault, locksAt, code, problem);
}

/// What the core answers to the window, or why it does not.
sealed class Answer {
  const Answer();
}

class Done extends Answer {
  const Done(this.result);

  final Map<String, Object?> result;
}

/// The core needs a proof: the bytes that it will cover, for the person to read first.
class NeedsProof extends Answer {
  const NeedsProof(this.request);

  final String request;

  Uint8List? get bytes => bytesOf(request);
}

class Refused extends Answer {
  const Refused(this.code, {this.message = '', this.wait = 0});

  final String code;

  /// In English. What the app shows comes from the code.
  final String message;

  /// The seconds before another password is looked at.
  final int wait;

  /// Whether the vault is not as it was when the person started, so trying again makes no sense.
  bool get isTheEnd =>
      const {'locked', 'unanswered', 'exists', 'missing'}.contains(code);
}

/// No answer: the person left the page before one, for the page before it or out of the whole flow.
class GaveUp extends Answer {
  const GaveUp({this.isBack = false});

  final bool isBack;
}

/// How far a check went: the repository that is being read, of an organization.
@immutable
class CheckProgress {
  const CheckProgress(this.organization, this.repository, this.of);

  final String organization;
  final int repository;
  final int of;
}

/// The way to the core: lines of JSON, which the native side of the app only passes on. See
/// docs/operator/mac-app.md#the-apps-child-process.
class Core extends ValueNotifier<VaultState> {
  Core([this._channel = const MethodChannel('codeman/core')])
    : super(const VaultState(VaultStatus.starting)) {
    _channel.setMethodCallHandler((call) async {
      if (call case MethodCall(
        method: 'line',
        arguments: final Uint8List line,
      )) {
        _read(line);
      }
    });
  }

  final MethodChannel _channel;
  final Map<String, Completer<Answer>> _waiting = {};
  final Map<String, ValueChanged<CheckProgress>> _hearing = {};
  int _count = 0;
  bool _wasTold = false;

  /// Whether this is a build for who makes the app, which shows the screens still to be made.
  bool isDevelopment = false;

  /// Asks for the state of now, which may have been told before anyone listened, and gives the
  /// choice of theme and language that was kept.
  Future<String?> begin() async {
    final now = await _channel.invokeMapMethod<String, Object?>('begin');
    isDevelopment = now?['development'] == true;
    // What was told meanwhile is newer.
    if (!_wasTold) {
      if (now?['state'] case final Uint8List line) {
        _read(line);
      } else {
        value = VaultState.read(null);
      }
    }
    return switch (now?['look']) {
      final String look => look,
      _ => null,
    };
  }

  /// Keeps the choice of theme and language, and nothing else.
  Future<void> keepLook(String look) =>
      _channel.invokeMethod('keep-look', look);

  /// Asks the core for something. A password may only be in [args]: it goes nowhere else, and the
  /// line that has it is erased here. See docs/operator/mac-app.md#where-the-password-goes.
  ///
  /// [onProgress] hears how far a check went, until its answer.
  Future<Answer> ask(
    String operation, [
    Map<String, Object> args = const {},
    ValueChanged<CheckProgress>? onProgress,
  ]) async {
    _count += 1;
    final id = 'w$_count';
    if (onProgress != null) _hearing[id] = onProgress;
    final answer = _waiting[id] = Completer<Answer>();
    final line = utf8.encode(
      '${jsonEncode({'v': 1, 'id': id, 'op': operation, 'args': args})}\n',
    );
    try {
      if (await _channel.invokeMethod<bool>('send', line) != true) {
        _finish(id, const Refused('unanswered'));
      }
    } on PlatformException {
      _finish(id, const Refused('unanswered'));
    } finally {
      line.fillRange(0, line.length, 0);
    }
    return answer.future;
  }

  void _finish(String id, Answer answer) {
    _hearing.remove(id);
    _waiting.remove(id)?.complete(answer);
  }

  void _read(Uint8List line) {
    Object? message;
    try {
      message = jsonDecode(utf8.decode(line));
    } on FormatException {
      // As below: it is not a line of the core's.
    }
    if (message case {
      'v': 1,
      'id': final String id,
      'progress': {
        'organization': final Object organization,
        'repository': final int repository,
        'of': final int of,
      },
    }) {
      _hearing[id]?.call(CheckProgress(nameOf(organization), repository, of));
      return;
    }
    if (message case {'v': 1, 'id': final String id}) {
      _finish(id, switch (message) {
        {'result': final Map<String, Object?> result} => Done(result),
        {'request': final String request} => NeedsProof(request),
        {
          'error':
              {'code': final String code} && final Map<Object?, Object?> error,
        } =>
          Refused(
            code,
            message: '${error['message'] ?? ''}',
            wait: switch (error['wait']) {
              final int seconds => seconds,
              _ => 0,
            },
          ),
        _ => const Refused('bad-message'),
      });
      return;
    }
    _wasTold = true;
    value = VaultState.read(switch (message) {
      {'v': 1, 'state': final Object state} => state,
      _ => null,
    });
    // Nobody is left to answer.
    if (value.code == 'core-ended') {
      for (final id in _waiting.keys.toList()) {
        _finish(id, const Refused('unanswered'));
      }
    }
  }
}

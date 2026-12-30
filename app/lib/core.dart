import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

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

/// The state of the vault, with a reason for a person when something is wrong.
@immutable
class VaultState {
  const VaultState(this.status, [this.problem]);

  /// Reads what the native side sends. Anything else than a state is shown as a failure, and never
  /// as a vault that is locked.
  factory VaultState.read(Object? message) {
    if (message case {
      'state': final String name,
      'problem': final String? problem,
    }) {
      final status = VaultStatus.values.asNameMap()[name];
      if (status != null) return VaultState(status, problem);
    }
    return const VaultState(
      VaultStatus.failed,
      'The app does not understand its own core. Install the app again.',
    );
  }

  final VaultStatus status;
  final String? problem;

  @override
  bool operator ==(Object other) =>
      other is VaultState && other.status == status && other.problem == problem;

  @override
  int get hashCode => Object.hash(status, problem);
}

/// The way to the core, through the native side of the app.
class Core extends ValueNotifier<VaultState> {
  Core([this._channel = const MethodChannel('codeman/core')])
    : super(const VaultState(VaultStatus.starting)) {
    _channel.setMethodCallHandler((call) async {
      if (call.method == 'state') {
        _wasTold = true;
        value = VaultState.read(call.arguments);
      }
    });
  }

  final MethodChannel _channel;
  bool _wasTold = false;

  /// Asks for the state of now, which may have been told before anyone listened.
  Future<void> begin() async {
    final state = VaultState.read(
      await _channel.invokeMethod<Object?>('state'),
    );
    // What was told meanwhile is newer.
    if (!_wasTold) value = state;
  }

  /// Locks the vault, and says whether it did.
  Future<bool> lock() async =>
      await _channel.invokeMethod<bool>('lock') ?? false;
}

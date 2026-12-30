import 'dart:async';

import 'package:flutter/foundation.dart';

import 'core.dart';
import 'report.dart';
import 'setup.dart';

/// The check of how everything is set up, and its result. It starts only when a person asks for
/// it. The result is only here, and stays when the vault locks: it has no credential. See
/// docs/operator/mac-app.md#the-result-of-a-check.
class Checkup extends ChangeNotifier {
  Checkup(this._core) {
    _core.addListener(_look);
  }

  final Core _core;
  int _runs = 0;

  /// The vault that all of this is about.
  String? _vault;

  /// The end of a check that the vault's lock cut.
  Future<void> _ending = Future.value();

  /// The latest result, which stays while another check runs.
  Setup? setup;

  bool isRunning = false;

  /// How far it went. Null before the first repository.
  CheckProgress? progress;

  /// Why the latest check gave no result.
  Refused? refused;

  /// Whether there is anything to show but the state of the vault.
  bool get hasAny => setup != null || isRunning || refused != null;

  @override
  void dispose() {
    _runs += 1;
    _core.removeListener(_look);
    super.dispose();
  }

  void _look() {
    if (!hasAny) return;
    final VaultState(:status, :vault) = _core.value;
    final isAnother = vault != null && vault != _vault;
    if (isAnother ||
        status == VaultStatus.missing ||
        status == VaultStatus.unusable) {
      if (isRunning) _cut();
      setup = null;
      refused = null;
    } else if (isRunning && status != VaultStatus.unlocked) {
      _cut();
      refused = const Refused('locked');
    } else {
      return;
    }
    notifyListeners();
  }

  /// Ends the run without waiting for its answer, which may come late.
  void _cut() {
    _runs += 1;
    isRunning = false;
    progress = null;
    _ending = _core.ask('doctor.stop');
  }

  /// Checks. After an unlock, the window may not know yet that the vault is open, so the core is
  /// the one that refuses.
  Future<void> run() async {
    if (isRunning) return;
    final run = _runs += 1;
    _vault = _core.value.vault;
    isRunning = true;
    progress = null;
    refused = null;
    notifyListeners();
    await _ending;
    if (run != _runs) return;
    final answer = await _core.ask('doctor.check', const {}, (progress) {
      if (run != _runs) return;
      this.progress = progress;
      notifyListeners();
    });
    // The vault locked meanwhile, or this object is gone.
    if (run != _runs) return;
    isRunning = false;
    progress = null;
    switch (answer) {
      case Done(:final result):
        try {
          setup = Setup.of(Report.read(result));
        } on FormatException {
          refused = const Refused('bad-message');
        }
      // The person stopped it, and knows.
      case Refused(code: 'stopped'):
        break;
      case final Refused refused:
        this.refused = refused;
      default:
        refused = const Refused('different');
    }
    notifyListeners();
  }

  /// Ends the check. Its answer comes to [run].
  Future<void> stop() async {
    if (isRunning) await _core.ask('doctor.stop');
  }
}

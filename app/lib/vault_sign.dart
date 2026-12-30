import 'package:material_ui/material_ui.dart';

import 'core.dart';
import 'scope.dart';
import 'symbols.dart';
import 'words.dart';

/// The state of the vault, in every screen and page: until when it is unlocked, and a button to
/// lock it.
class VaultSign extends StatefulWidget {
  const VaultSign(this.state, {this.isBar = false, super.key});

  final VaultState state;

  /// Whether it is one line at the top of a page. It then says only that the vault is unlocked:
  /// the page says the rest that matters to it.
  final bool isBar;

  @override
  State<VaultSign> createState() => _VaultSignState();
}

class _VaultSignState extends State<VaultSign> {
  bool _isBusy = false;
  bool _failed = false;

  @override
  void didUpdateWidget(VaultSign old) {
    super.didUpdateWidget(old);
    if (widget.state.status != VaultStatus.unlocked) _failed = false;
  }

  /// The button stays enabled, since a disabled one loses the focus.
  Future<void> _lock() async {
    if (_isBusy) return;
    _isBusy = true;
    final answer = await Scope.of(context).core.ask('vault.lock');
    if (!mounted) return;
    setState(() {
      _isBusy = false;
      _failed = answer is! Done;
    });
  }

  @override
  Widget build(BuildContext context) {
    final isUnlocked = widget.state.status == VaultStatus.unlocked;
    final lock = OutlinedButton(
      onPressed: _lock,
      child: Text(context.say(Say.lock)),
    );
    final failure = Text(
      context.say(Say.didNotLock),
      style: context.texts.labelMedium!.copyWith(
        color: context.palette.problem,
      ),
    );
    if (widget.isBar) {
      if (!isUnlocked) return const SizedBox.shrink();
      return Row(
        mainAxisSize: MainAxisSize.min,
        spacing: 14,
        children: [
          Flexible(
            child: Semantics(
              container: true,
              liveRegion: true,
              child: _failed ? failure : _state(context),
            ),
          ),
          lock,
        ],
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 8,
      children: [
        Semantics(container: true, liveRegion: true, child: _state(context)),
        if (isUnlocked) ...[if (_failed) failure, lock],
      ],
    );
  }

  Widget _state(BuildContext context) {
    final palette = context.palette;
    final VaultState(:status, :locksAt) = widget.state;
    final (icon, words, color) = switch (status) {
      VaultStatus.starting => (Symbols.progress, Say.starting, palette.soft),
      VaultStatus.missing => (Symbols.removeCircle, Say.noVault, palette.soft),
      VaultStatus.locked => (Symbols.lock, Say.vaultLocked, palette.soft),
      VaultStatus.unlocked => (
        Symbols.lockOpen,
        Say.vaultUnlocked,
        palette.accent,
      ),
      VaultStatus.unusable => (
        Symbols.error,
        Say.vaultUnusable,
        palette.problem,
      ),
      VaultStatus.failed => (Symbols.error, Say.notWorking, palette.problem),
    };
    final until = status == VaultStatus.unlocked && locksAt != null
        ? context.hourOf(locksAt)
        : null;
    if (widget.isBar) {
      final line = until == null
          ? words
          : Say.vaultUnlockedUntil.put('time', until);
      return Sign(icon, context.say(line), color);
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 2,
      children: [
        Sign(icon, context.say(words), color),
        if (until != null)
          Padding(
            padding: const EdgeInsets.only(left: 26),
            child: Text(
              context.say(Say.until.put('time', until)),
              style: context.texts.bodySmall,
            ),
          ),
      ],
    );
  }
}

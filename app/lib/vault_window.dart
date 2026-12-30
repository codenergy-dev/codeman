import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

import 'core.dart';

/// The app's window for now: how the vault is, and a button to lock it. The screens of the design
/// come after it. It uses only the widgets of the Flutter SDK, with no design library.
class VaultWindow extends StatelessWidget {
  const VaultWindow({required this.core, super.key});

  final Core core;

  @override
  Widget build(BuildContext context) => WidgetsApp(
    title: 'Codeman',
    color: const Color(0xFF3B5BDB),
    debugShowCheckedModeBanner: false,
    builder: (context, _) {
      final isDark =
          MediaQuery.platformBrightnessOf(context) == Brightness.dark;
      final ink = isDark ? const Color(0xFFF1F3F5) : const Color(0xFF212529);
      return ColoredBox(
        color: isDark ? const Color(0xFF212529) : const Color(0xFFF8F9FA),
        child: DefaultTextStyle(
          style: TextStyle(
            color: ink,
            fontFamily: '.AppleSystemUIFont',
            fontSize: 14,
            height: 1.5,
          ),
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 440),
              child: Padding(
                padding: const EdgeInsets.all(24),
                // Without a screen of its own, nothing else would take the Tab key.
                child: FocusScope(
                  autofocus: true,
                  child: ValueListenableBuilder(
                    valueListenable: core,
                    builder: (context, state, _) =>
                        _Vault(state: state, lock: core.lock, ink: ink),
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    },
  );
}

/// What each state is called, and what it means for the person.
({String title, String text}) textsOf(VaultStatus status) => switch (status) {
  VaultStatus.starting => (title: 'Starting…', text: ''),
  VaultStatus.missing => (
    title: 'There is no vault yet',
    text: 'This version of the app cannot create one.',
  ),
  VaultStatus.locked => (
    title: 'The vault is locked',
    text: 'This version of the app cannot unlock it.',
  ),
  VaultStatus.unlocked => (
    title: 'The vault is unlocked',
    text: 'Every program of your user can make safe reads until it locks.',
  ),
  VaultStatus.unusable => (title: 'The vault cannot be used', text: ''),
  VaultStatus.failed => (title: 'Codeman does not work', text: ''),
};

class _Vault extends StatelessWidget {
  const _Vault({required this.state, required this.lock, required this.ink});

  final VaultState state;
  final Future<bool> Function() lock;
  final Color ink;

  @override
  Widget build(BuildContext context) {
    final (:title, :text) = textsOf(state.status);
    return Semantics(
      liveRegion: true,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        spacing: 12,
        children: [
          Text(
            title,
            style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w600),
          ),
          for (final line in [text, state.problem ?? ''])
            if (line.isNotEmpty) Text(line, textAlign: TextAlign.center),
          if (state.status == VaultStatus.unlocked)
            _LockButton(lock: lock, ink: ink),
        ],
      ),
    );
  }
}

class _LockButton extends StatefulWidget {
  const _LockButton({required this.lock, required this.ink});

  final Future<bool> Function() lock;
  final Color ink;

  @override
  State<_LockButton> createState() => _LockButtonState();
}

class _LockButtonState extends State<_LockButton> {
  bool _isFocused = false;
  bool _failed = false;

  Future<void> _press() async {
    final locked = await widget.lock();
    if (mounted) setState(() => _failed = !locked);
  }

  @override
  Widget build(BuildContext context) => Column(
    spacing: 12,
    children: [
      Semantics(
        button: true,
        child: FocusableActionDetector(
          mouseCursor: SystemMouseCursors.click,
          onShowFocusHighlight: (value) => setState(() => _isFocused = value),
          shortcuts: const {
            SingleActivator(LogicalKeyboardKey.enter): ActivateIntent(),
            SingleActivator(LogicalKeyboardKey.space): ActivateIntent(),
          },
          actions: {
            ActivateIntent: CallbackAction<ActivateIntent>(
              onInvoke: (_) => _press(),
            ),
          },
          child: GestureDetector(
            onTap: _press,
            child: DecoratedBox(
              decoration: BoxDecoration(
                border: Border.all(
                  color: widget.ink,
                  width: _isFocused ? 2 : 1,
                  strokeAlign: BorderSide.strokeAlignOutside,
                ),
                borderRadius: BorderRadius.circular(6),
              ),
              child: const Padding(
                padding: EdgeInsets.symmetric(horizontal: 20, vertical: 6),
                child: Text('Lock'),
              ),
            ),
          ),
        ),
      ),
      if (_failed)
        const Text('It did not lock. Quit the app, which locks the vault.'),
    ],
  );
}

import 'dart:async';

import 'package:flutter/semantics.dart';
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'core.dart';
import 'request.dart';
import 'scope.dart';
import 'sentences.dart';
import 'symbols.dart';
import 'words.dart';

/// How long a request is worth something, by the broker's clock.
const requestLife = Duration(minutes: 2);

/// Asks the core for an operation that needs a proof, and the person to confirm it. The answer is
/// [Done], a [Refused] to show, or null when the person gave up.
///
/// [asks] is called when the core has what it needs of [args], before the person is asked.
///
/// Call it only when the person has just pressed a button for that operation: nothing else may
/// make the app ask for a password. See docs/operator/mac-app.md#who-can-make-the-app-ask.
Future<Answer?> confirmed(
  BuildContext context,
  String operation, {
  Map<String, Object> args = const {},
  Asked Function(String vault)? asked,
  VoidCallback? asks,
}) async {
  final Scope(:core, :sentences) = Scope.of(context);
  final vault = core.value.vault ?? '';
  final expected =
      asked?.call(vault) ?? Asked(vault: vault, operation: operation);
  final answer = await core.ask(operation, args);
  if (answer is! NeedsProof) return answer;
  if (!context.mounted || !_isRight(sentences, answer, expected)) {
    await core.ask('cancel');
    return context.mounted ? const Refused('different') : null;
  }
  asks?.call();
  return showDialog<Answer>(
    context: context,
    barrierDismissible: false,
    builder: (_) => _Confirmation(first: answer, asked: expected),
  );
}

bool _isRight(Sentences sentences, NeedsProof answer, Asked asked) {
  try {
    _shown(sentences, answer, asked, Language.english);
    return true;
  } on DifferentRequest {
    return false;
  }
}

/// The text of a request, made only from the bytes that the proof covers.
Shown _shown(
  Sentences sentences,
  NeedsProof answer,
  Asked asked,
  Language language,
) {
  final bytes = answer.bytes;
  if (bytes == null) throw const DifferentRequest();
  return sentences.shown(ReadRequest.from(bytes), asked, language);
}

class _Confirmation extends StatefulWidget {
  const _Confirmation({required this.first, required this.asked});

  final NeedsProof first;
  final Asked asked;

  @override
  State<_Confirmation> createState() => _ConfirmationState();
}

class _ConfirmationState extends State<_Confirmation> {
  final _password = TextEditingController();
  final _focus = FocusNode();
  late NeedsProof _request = widget.first;
  Refused? _refused;
  bool _isBusy = false;
  bool _isGone = false;
  int _wait = 0;
  Timer? _life;
  Timer? _countdown;
  Core? _core;

  @override
  void initState() {
    super.initState();
    _begin();
    _password.addListener(() => setState(() {}));
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_core == null) (_core = Scope.of(context).core).addListener(_look);
  }

  @override
  void dispose() {
    _core?.removeListener(_look);
    _life?.cancel();
    _countdown?.cancel();
    _password.dispose();
    _focus.dispose();
    super.dispose();
  }

  void _begin() {
    _life?.cancel();
    _isGone = false;
    _life = Timer(requestLife, () {
      if (_isBusy) return;
      _password.clear();
      setState(() => _isGone = true);
    });
  }

  /// The vault may lock, or open, for another reason while the person reads.
  void _look() {
    if (_isBusy) return;
    final needed = widget.asked.operation == 'vault.unlock'
        ? VaultStatus.locked
        : VaultStatus.unlocked;
    if (_core!.value.status != needed)
      unawaited(_leave(const Refused('locked')));
  }

  /// Closes the window, once. The core forgets the request.
  Future<void> _leave([Answer? answer]) async {
    if (!mounted || _isLeaving) return;
    _isLeaving = true;
    _password.clear();
    final core = _core!;
    Navigator.of(context).pop(answer);
    if (answer is! Done) await core.ask('cancel');
  }

  bool _isLeaving = false;

  bool get _mayConfirm =>
      !_isBusy && !_isGone && _wait == 0 && _password.text.isNotEmpty;

  Future<void> _confirm() async {
    if (!_mayConfirm) return;
    final password = _password.text;
    _password.clear();
    setState(() {
      _isBusy = true;
      _refused = null;
    });
    final answer = await _core!.ask('confirm', {
      'request': _request.request,
      'password': password,
    });
    if (!mounted) return;
    if (answer is Refused &&
        const {
          'not-confirmed',
          'expired',
          'changed',
          'slow-down',
        }.contains(answer.code)) {
      return _again(answer);
    }
    _isBusy = false;
    await _leave(answer);
  }

  /// Each request takes one answer, so another try needs a new one, read and compared again.
  Future<void> _again([Refused? refused]) async {
    setState(() => _isBusy = true);
    final answer = await _core!.ask('again');
    if (!mounted) return;
    if (answer is! NeedsProof ||
        !_isRight(Scope.of(context).sentences, answer, widget.asked)) {
      _isBusy = false;
      return _leave(answer is Refused ? answer : const Refused('different'));
    }
    setState(() {
      _isBusy = false;
      _request = answer;
      _refused = refused;
      _wait = refused?.wait ?? 0;
      _begin();
    });
    _count();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _focus.requestFocus();
    });
  }

  void _count() {
    _countdown?.cancel();
    if (_wait == 0) return;
    _countdown = Timer.periodic(const Duration(seconds: 1), (timer) {
      setState(() => _wait -= 1);
      if (_wait == 0) timer.cancel();
    });
  }

  @override
  Widget build(BuildContext context) {
    final Scope(:sentences, :language) = Scope.of(context);
    final shown = _shown(sentences, _request, widget.asked, language);
    final isUnlock = widget.asked.operation == 'vault.unlock';
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop && !_isBusy) unawaited(_leave());
      },
      child: Panel(
        title: shown.title,
        // Each way out of the window is a button, and Escape is Cancel.
        escape: _isBusy ? null : _leave,
        actions: [
          if (_isGone)
            FilledButton(
              onPressed: _isBusy ? null : _again,
              child: Text(context.say(Say.askAgain)),
            )
          else
            FilledButton(
              onPressed: _mayConfirm ? _confirm : null,
              child: Text(
                context.say(
                  _isBusy
                      ? Say.checking
                      : isUnlock
                      ? Say.unlock
                      : Say.confirm,
                ),
              ),
            ),
          OutlinedButton(
            onPressed: _isBusy ? null : _leave,
            child: Text(context.say(Say.cancel)),
          ),
        ],
        foot: [
          if (_isGone)
            Notice(context.say(Say.requestGone), kind: NoticeKind.warning)
          else ...[
            if (_refused case final refused?) refusedNotice(context, refused),
            if (_wait > 0)
              Sign(
                Symbols.progress,
                context.say(Say.waitFor.put('seconds', '$_wait')),
                context.palette.soft,
              ),
            PasswordField(
              label: context.say(isUnlock ? Say.password : Say.currentPassword),
              controller: _password,
              focus: _focus,
              isHeld: _isBusy,
              autofocus: true,
              onSubmitted: _confirm,
            ),
          ],
        ],
        children: [
          if (shown.rows.isNotEmpty) _Rows(shown.rows),
          if (shown.notes.isNotEmpty) Bullets(shown.notes),
          Text(
            sentences.text('ending').of(language),
            style: context.texts.bodySmall,
          ),
        ],
      ),
    );
  }
}

class _Rows extends StatelessWidget {
  const _Rows(this.rows);

  final List<(String, String)> rows;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      for (final (label, value) in rows)
        MergeSemantics(
          child: Container(
            padding: const EdgeInsets.symmetric(vertical: 8),
            decoration: BoxDecoration(
              border: Border(bottom: BorderSide(color: context.palette.line)),
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 16,
              children: [
                Expanded(
                  flex: 2,
                  child: Text(
                    label,
                    style: TextStyle(color: context.palette.soft),
                  ),
                ),
                Expanded(flex: 3, child: Text(value)),
              ],
            ),
          ),
        ),
    ],
  );
}

/// A window over the others. Its text scrolls when it does not fit, with a bar that says so. The
/// title, what the person fills in and the buttons are always in sight.
class Panel extends StatefulWidget {
  const Panel({
    required this.title,
    required this.children,
    required this.foot,
    required this.actions,
    required this.escape,
    super.key,
  });

  final String title;
  final List<Widget> children;
  final List<Widget> foot;
  final List<Widget> actions;

  /// What Escape does.
  final VoidCallback? escape;

  @override
  State<Panel> createState() => _PanelState();
}

class _PanelState extends State<Panel> {
  final _scroll = ScrollController();

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => CallbackShortcuts(
    bindings: {
      const SingleActivator(LogicalKeyboardKey.escape): ?widget.escape,
    },
    child: Dialog(
      insetPadding: const EdgeInsets.all(16),
      semanticsRole: SemanticsRole.alertDialog,
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 580),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(28, 24, 28, 12),
              child: Heading(widget.title),
            ),
            Flexible(
              child: Scrollbar(
                controller: _scroll,
                thumbVisibility: true,
                child: ScrollConfiguration(
                  behavior: ScrollConfiguration.of(context)
                      .copyWith(scrollbars: false),
                  child: SingleChildScrollView(
                    controller: _scroll,
                    padding: const EdgeInsets.symmetric(horizontal: 28),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      spacing: 14,
                      children: widget.children,
                    ),
                  ),
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(28, 16, 28, 24),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                spacing: 16,
                children: [
                  ...widget.foot,
                  Wrap(spacing: 12, runSpacing: 12, children: widget.actions),
                ],
              ),
            ),
          ],
        ),
      ),
    ),
  );
}

/// A field for a password: hidden, with no suggestion and no correction, and pasting works. What
/// is typed leaves the memory only when Dart collects it, so whoever reads it clears the field at
/// once. See docs/operator/mac-app.md#where-the-password-goes.
///
/// While it [isHeld], it takes no typing. It is never disabled or read-only: when its text changes
/// at the same time, as it does here, Flutter 3.50.4 crashes on macOS with a screen reader on. See
/// docs/operator/mac-app.md#a-field-is-never-disabled.
class PasswordField extends StatelessWidget {
  const PasswordField({
    required this.label,
    required this.controller,
    this.focus,
    this.isHeld = false,
    this.autofocus = false,
    this.onChanged,
    this.onSubmitted,
    super.key,
  });

  final String label;
  final TextEditingController controller;
  final FocusNode? focus;
  final bool isHeld;
  final bool autofocus;
  final ValueChanged<String>? onChanged;
  final VoidCallback? onSubmitted;

  @override
  Widget build(BuildContext context) => LabeledField(
    label: label,
    child: Opacity(
      opacity: isHeld ? 0.5 : 1,
      child: TextField(
        controller: controller,
        focusNode: focus,
        autofocus: autofocus,
        obscureText: true,
        autocorrect: false,
        enableSuggestions: false,
        inputFormatters: [
          if (isHeld) TextInputFormatter.withFunction((before, _) => before),
        ],
        onChanged: onChanged,
        // Enter does not take the focus away, as when the password cannot be sent yet.
        onEditingComplete: () {},
        onSubmitted: (_) => isHeld ? null : onSubmitted?.call(),
      ),
    ),
  );
}

/// A field with its label above it, which a screen reader says with the field.
class LabeledField extends StatelessWidget {
  const LabeledField({required this.label, required this.child, super.key});

  final String label;
  final Widget child;

  @override
  Widget build(BuildContext context) => ConstrainedBox(
    constraints: const BoxConstraints(maxWidth: 420),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 6,
      children: [
        ExcludeSemantics(child: Text(label, style: context.texts.labelLarge)),
        Semantics(label: label, child: child),
      ],
    ),
  );
}

import 'dart:async';

import 'package:material_ui/material_ui.dart';

import 'core.dart';
import 'page.dart';
import 'request.dart';
import 'scope.dart';
import 'sentences.dart';
import 'words.dart';

/// How long a request is worth something, by the broker's clock.
const requestLife = Duration(minutes: 2);

/// Asks the core for an operation that needs a proof, and the person to confirm it. The answer is
/// [Done], a [Refused] to show, or a [GaveUp].
///
/// [step] is for a flow of several pages, of which this is one.
///
/// [asks] is called when the core has what it needs of [args], before the person is asked.
///
/// Call it only when the person has just pressed a button for that operation: nothing else may
/// make the app ask for a password. See docs/operator/mac-app.md#who-can-make-the-app-ask.
Future<Answer> confirmed(
  BuildContext context,
  String operation, {
  Map<String, Object> args = const {},
  Asked Function(String vault)? asked,
  VoidCallback? asks,
  (int, int)? step,
}) async {
  final Scope(:core, :sentences) = Scope.of(context);
  final vault = core.value.vault ?? '';
  final expected =
      asked?.call(vault) ?? Asked(vault: vault, operation: operation);
  final answer = await core.ask(operation, args);
  if (answer is! NeedsProof) return answer;
  final isRight = _isRight(sentences, answer, expected);
  if (!isRight || !context.mounted || !isInSight(context)) {
    await core.ask('cancel');
    return isRight ? const GaveUp() : const Refused('different');
  }
  asks?.call();
  final confirmation = _Confirmation(
    first: answer,
    asked: expected,
    step: step,
  );
  return await openPage<Answer>(context, confirmation) ?? const GaveUp();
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
  const _Confirmation({
    required this.first,
    required this.asked,
    required this.step,
  });

  final NeedsProof first;
  final Asked asked;
  final (int, int)? step;

  @override
  State<_Confirmation> createState() => _ConfirmationState();
}

class _ConfirmationState extends State<_Confirmation> {
  final _password = TextEditingController();
  final _focus = FocusNode();
  final _askFocus = FocusNode();
  late NeedsProof _request = widget.first;
  Refused? _refused;
  bool _isBusy = false;
  bool _isGone = false;
  int _wait = 0;
  Timer? _life;
  Timer? _countdown;
  late final Core _core = Scope.of(context).core;

  @override
  void initState() {
    super.initState();
    _begin();
    _password.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _life?.cancel();
    _countdown?.cancel();
    _password.dispose();
    _focus.dispose();
    _askFocus.dispose();
    super.dispose();
  }

  void _begin() {
    _life?.cancel();
    _isGone = false;
    _life = Timer(requestLife, () {
      if (_isBusy) return;
      _password.clear();
      setState(() => _isGone = true);
      _goTo(_askFocus);
    });
  }

  /// Closes the page. The core forgets the request.
  Future<void> _leave(Answer answer) async {
    if (!mounted || !isInSight(context)) return;
    final core = _core;
    _password.clear();
    leavePage(context, answer);
    if (answer is! Done) await core.ask('cancel');
  }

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
    final answer = await _core.ask('confirm', {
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
    final answer = await _core.ask('again');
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
    _goTo(_focus);
  }

  void _goTo(FocusNode node) =>
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) node.requestFocus();
      });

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
    return FlowPage(
      title: shown.title,
      step: widget.step,
      needs: isUnlock ? VaultStatus.locked : VaultStatus.unlocked,
      isHeld: () => _isBusy,
      leave: _leave,
      actions: [
        if (_isGone)
          FilledButton(
            key: const ValueKey('again'),
            focusNode: _askFocus,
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
                    : _wait > 0
                    ? Say.waitFor.put('seconds', '$_wait')
                    : isUnlock
                    ? Say.unlock
                    : Say.confirm,
              ),
            ),
          ),
      ],
      foot: [
        if (_isGone)
          Notice(context.say(Say.requestGone), kind: NoticeKind.warning)
        else ...[
          if (_refused case final refused?) refusedNotice(context, refused),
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

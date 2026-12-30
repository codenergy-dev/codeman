import 'package:material_ui/material_ui.dart';

import 'core.dart';
import 'page.dart';
import 'scope.dart';
import 'sentences.dart';
import 'words.dart';

/// The page of a new password, typed twice, with the advice of
/// docs/operator/vault.md#the-password. The core decides whether it is accepted, and asks for a yes
/// for a short one. It is left with the [Answer] of the core.
class NewPassword extends StatefulWidget {
  const NewPassword({
    required this.title,
    required this.about,
    required this.submit,
    required this.busy,
    required this.needs,
    required this.send,
    this.step,
    super.key,
  });

  final Words title;
  final Words about;
  final Words submit;
  final Words busy;

  final VaultStatus needs;
  final (int, int)? step;

  /// Gives the password to the core, with the context of this page. It calls `forget` as soon as
  /// the password is not needed any more, if that is before the end.
  final Future<Answer> Function(
    BuildContext context,
    Map<String, Object> args,
    VoidCallback forget,
  )
  send;

  @override
  State<NewPassword> createState() => _NewPasswordState();
}

class _NewPasswordState extends State<NewPassword> {
  final _password = TextEditingController();
  final _again = TextEditingController();
  final _focus = FocusNode();
  final _againFocus = FocusNode();
  final _chooseFocus = FocusNode();
  bool _isBusy = false;
  bool _isShort = false;
  bool _isDifferent = false;
  Refused? _refused;

  @override
  void dispose() {
    _password.dispose();
    _again.dispose();
    _focus.dispose();
    _againFocus.dispose();
    _chooseFocus.dispose();
    super.dispose();
  }

  /// What was said of a password does not hold for another.
  void _typed([String? _]) => setState(() {
    _isShort = _isDifferent = false;
    _refused = null;
  });

  Future<void> _send({bool acceptsShort = false}) async {
    if (_isBusy || _password.text.isEmpty) return;
    if (_password.text != _again.text) {
      setState(() => _isDifferent = true);
      return _goTo(_againFocus);
    }
    setState(() {
      _isBusy = true;
      _isShort = false;
      _refused = null;
    });
    final answer = await widget.send(context, {
      'password': _password.text,
      'accepts-short': acceptsShort,
    }, _forget);
    if (!mounted) return;
    if (answer is Done ||
        (answer is Refused && answer.isTheEnd) ||
        (answer is GaveUp && !answer.isBack)) {
      return _leave(answer);
    }
    final isShort = answer is Refused && answer.code == 'short-password';
    if (!isShort) _forget();
    setState(() {
      _isBusy = false;
      _isShort = isShort;
      _refused = answer is Refused && !isShort ? answer : null;
    });
    _goTo(isShort ? _chooseFocus : _focus);
  }

  void _leave(Answer answer) => leavePage(context, answer);

  /// The keyboard goes on from where the person has something to do, once that is on the screen.
  void _goTo(FocusNode node) =>
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) node.requestFocus();
      });

  void _forget() {
    if (!mounted) return;
    _password.clear();
    _again.clear();
  }

  void _chooseAnother() {
    _forget();
    _typed();
    _focus.requestFocus();
  }

  @override
  Widget build(BuildContext context) {
    final Scope(:sentences, :language) = Scope.of(context);
    String text(String name) => sentences.text(name).of(language);
    return FlowPage(
      title: context.say(widget.title),
      step: widget.step,
      needs: widget.needs,
      first: _focus,
      isHeld: () => _isBusy,
      leave: _leave,
      actions: _isShort
          ? [
              FilledButton(
                focusNode: _chooseFocus,
                onPressed: _chooseAnother,
                child: Text(context.say(Say.chooseAnother)),
              ),
              OutlinedButton(
                onPressed: () => _send(acceptsShort: true),
                child: Text(context.say(Say.keepShort)),
              ),
            ]
          : [
              FilledButton(
                onPressed:
                    _isBusy || _password.text.isEmpty || _again.text.isEmpty
                    ? null
                    : _send,
                child: Text(context.say(_isBusy ? widget.busy : widget.submit)),
              ),
            ],
      foot: [
        if (_isDifferent)
          Notice(context.say(Say.notTheSame), kind: NoticeKind.problem),
        if (_refused case final refused?) refusedNotice(context, refused),
        if (_isShort) Notice(text('short-password'), kind: NoticeKind.warning),
      ],
      children: [
        Prose(context.say(widget.about)),
        Bullets([text('choose-password'), text('no-recovery')]),
        PasswordField(
          label: context.say(Say.newPassword),
          controller: _password,
          focus: _focus,
          onChanged: _typed,
          isHeld: _isBusy,
          onSubmitted: _againFocus.requestFocus,
        ),
        _Length(_password.text.runes.length),
        PasswordField(
          label: context.say(Say.sameAgain),
          controller: _again,
          focus: _againFocus,
          onChanged: _typed,
          isHeld: _isBusy,
          onSubmitted: _send,
        ),
      ],
    );
  }
}

/// How long the password is, against what is recommended. It never says that one is strong, since
/// the length alone does not show it.
class _Length extends StatelessWidget {
  const _Length(this.length);

  static const recommended = 15;

  final int length;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final words = length < recommended ? Say.lengthOf : Say.lengthEnough;
    return ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 420),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        spacing: 6,
        children: [
          ExcludeSemantics(
            child: Container(
              height: 8,
              decoration: BoxDecoration(
                border: Border.all(color: palette.ink),
                borderRadius: BorderRadius.circular(2),
              ),
              alignment: Alignment.centerLeft,
              child: FractionallySizedBox(
                widthFactor: (length / recommended).clamp(0, 1),
                child: ColoredBox(
                  color: palette.accent,
                  child: const SizedBox.expand(),
                ),
              ),
            ),
          ),
          Text(
            context.say(words.put('length', '$length')),
            style: context.texts.bodySmall,
          ),
        ],
      ),
    );
  }
}

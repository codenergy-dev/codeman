import 'package:material_ui/material_ui.dart';

import 'confirmation.dart';
import 'core.dart';
import 'scope.dart';
import 'sentences.dart';
import 'words.dart';

/// What the screen tells after something was done, until the person dismisses it. The app keeps
/// it, so that going to another screen does not lose it.
@immutable
class News {
  const News(this.words, {this.kind = NoticeKind.good, this.path})
    : refused = null;
  const News.refused(Refused this.refused)
    : words = null,
      kind = NoticeKind.problem,
      path = null;

  final Words? words;
  final NoticeKind kind;
  final String? path;
  final Refused? refused;
}

/// The Vault screen: the vault's state, and all that a person does with it.
class VaultScreen extends StatefulWidget {
  const VaultScreen({required this.news, super.key});

  final ValueNotifier<News?> news;

  @override
  State<VaultScreen> createState() => _VaultScreenState();
}

class _VaultScreenState extends State<VaultScreen> {
  bool _isBusy = false;

  /// The state of the vault in which the person opened the form of a new password. In another one
  /// it is gone, and does not come back by itself.
  VaultStatus? _formIn;
  final _formButton = FocusNode();
  Core? _core;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_core == null) (_core = Scope.of(context).core).addListener(_look);
  }

  void _look() {
    if (_core!.value.status != _formIn) _formIn = null;
  }

  /// Does one thing at a time. The buttons stay enabled, since a disabled one loses the focus.
  Future<void> _do(Future<News?> Function() work) async {
    if (_isBusy) return;
    _isBusy = true;
    widget.news.value = null;
    widget.news.value = await work();
    _isBusy = false;
  }

  void _openForm() {
    widget.news.value = null;
    setState(() => _formIn = _core!.value.status);
  }

  void _closeForm() {
    if (!mounted || _formIn == null) return;
    setState(() => _formIn = null);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _formButton.requestFocus();
    });
  }

  @override
  void dispose() {
    _core?.removeListener(_look);
    _formButton.dispose();
    super.dispose();
  }

  Future<News?> _unlock() async =>
      switch (await confirmed(context, 'vault.unlock')) {
        Done(result: {'older': true}) => const News(
          Say.older,
          kind: NoticeKind.warning,
        ),
        final Refused refused => News.refused(refused),
        _ => null,
      };

  Future<News?> _lock() async => switch (await _core!.ask('vault.lock')) {
    Done() => null,
    _ => const News(Say.didNotLock, kind: NoticeKind.problem),
  };

  Future<News?> _reset() async {
    final core = _core!;
    final isSure = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (_) => const _Reset(),
    );
    if (isSure != true) return null;
    return switch (await core.ask('vault.reset')) {
      Done(result: {'path': final String path}) => News(
        Say.wasSetAside,
        kind: NoticeKind.warning,
        path: path,
      ),
      final Refused refused => News.refused(refused),
      _ => null,
    };
  }

  @override
  Widget build(BuildContext context) {
    final Scope(:core, :sentences) = Scope.of(context);
    final news = widget.news;
    // The new state of the vault may come before the answer, and take the form away.
    ValueChanged<Answer> ended(Words words) => (answer) {
      news.value = answer is Refused ? News.refused(answer) : News(words);
      _closeForm();
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 24,
      children: [
        ValueListenableBuilder(
          valueListenable: widget.news,
          builder: (context, news, _) => Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            spacing: 24,
            children: [
              Heading(context.say(Say.vault), level: 1),
              if (news != null)
                _NewsNotice(news, dismiss: () => widget.news.value = null),
            ],
          ),
        ),
        ValueListenableBuilder(
          valueListenable: core,
          builder: (context, state, _) => Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            spacing: 28,
            children: switch (state.status) {
              VaultStatus.starting => [Prose(context.say(Say.starting))],
              VaultStatus.missing => [
                if (_formIn == null)
                  _Part(
                    title: context.say(Say.missingTitle),
                    about: context.say(Say.missingAbout),
                    children: [
                      FilledButton(
                        focusNode: _formButton,
                        onPressed: _openForm,
                        child: Text(context.say(Say.create)),
                      ),
                    ],
                  )
                else
                  NewPassword(
                    key: const ValueKey('create'),
                    title: Say.createTitle,
                    about: Say.createAbout,
                    submit: Say.createTitle,
                    busy: Say.creating,
                    cancel: _closeForm,
                    send: (args, _) => core.ask('vault.create', args),
                    ended: ended(Say.created),
                  ),
              ],
              VaultStatus.locked => [
                _Part(
                  title: context.say(Say.lockedTitle),
                  about: context.say(Say.lockedAbout),
                  children: [
                    FilledButton(
                      onPressed: () => _do(_unlock),
                      child: Text(context.say(Say.unlock)),
                    ),
                  ],
                ),
                _resetPart(context, isDamaged: false),
              ],
              VaultStatus.unlocked => [
                _Part(
                  title: context.say(switch (state.locksAt) {
                    final time? => Say.unlockedTitle.put(
                      'time',
                      context.hourOf(time),
                    ),
                    null => Say.unlockedTitleWithoutTime,
                  }),
                  about: context.say(Say.unlockedAbout),
                  children: [
                    FilledButton(
                      onPressed: () => _do(_lock),
                      child: Text(context.say(Say.lockTheVault)),
                    ),
                  ],
                ),
                if (_formIn != null)
                  NewPassword(
                    key: const ValueKey('change'),
                    title: Say.changeTitle,
                    about: Say.changeAbout,
                    submit: Say.goOn,
                    busy: Say.goOn,
                    cancel: _closeForm,
                    send: (args, forget) => confirmed(
                      context,
                      'vault.change-password',
                      args: args,
                      asks: forget,
                      asked: (vault) => Asked(
                        vault: vault,
                        operation: 'vault.change-password',
                        made: const {
                          'kdf-memory',
                          'kdf-passes',
                          'kdf-lanes',
                          'kdf-salt',
                          'wrap-key',
                          'proof-key',
                        },
                      ),
                    ),
                    ended: ended(Say.changed),
                  )
                else ...[
                  _Part(
                    title: context.say(Say.changeTitle),
                    about: context.say(Say.changeAbout),
                    level: 3,
                    children: [
                      OutlinedButton(
                        focusNode: _formButton,
                        onPressed: _openForm,
                        child: Text(context.say(Say.change)),
                      ),
                    ],
                  ),
                  _resetPart(context, isDamaged: false),
                ],
              ],
              VaultStatus.unusable => [
                _problem(context, sentences, state, Say.vaultUnusable),
                _resetPart(context, isDamaged: true),
              ],
              VaultStatus.failed => [
                _problem(context, sentences, state, Say.notWorking),
              ],
            },
          ),
        ),
        const Divider(height: 1),
        Prose(context.say(Say.whatItIs), isSoft: true),
      ],
    );
  }

  Widget _problem(
    BuildContext context,
    Sentences sentences,
    VaultState state,
    Words title,
  ) => _Part(
    title: context.say(title),
    children: [
      problemNotice(
        context,
        sentences.ofState(state.code),
        message: state.problem ?? '',
      ),
    ],
  );

  Widget _resetPart(BuildContext context, {required bool isDamaged}) => _Part(
    title: context.say(isDamaged ? Say.resetDamagedTitle : Say.resetTitle),
    about: context.say(isDamaged ? Say.resetDamagedAbout : Say.resetAbout),
    level: 3,
    children: [
      OutlinedButton(
        onPressed: () => _do(_reset),
        child: Text(context.say(Say.reset)),
      ),
    ],
  );
}

class _Part extends StatelessWidget {
  const _Part({
    required this.title,
    required this.children,
    this.about,
    this.level = 2,
  });

  final String title;
  final String? about;
  final int level;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    spacing: 10,
    children: [
      Heading(title, level: level),
      if (about case final about?) Prose(about),
      for (final child in children)
        Padding(padding: const EdgeInsets.only(top: 4), child: child),
    ],
  );
}

class _NewsNotice extends StatefulWidget {
  _NewsNotice(this.news, {required this.dismiss}) : super(key: ObjectKey(news));

  final News news;
  final VoidCallback dismiss;

  @override
  State<_NewsNotice> createState() => _NewsNoticeState();
}

class _NewsNoticeState extends State<_NewsNotice> {
  @override
  void initState() {
    super.initState();
    // What was done may have been further down.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) Scrollable.maybeOf(context)?.position.jumpTo(0);
    });
  }

  @override
  Widget build(BuildContext context) {
    final news = widget.news;
    final actions = [
      OutlinedButton(
        onPressed: widget.dismiss,
        child: Text(context.say(Say.dismiss)),
      ),
    ];
    if (news.refused case final refused?) {
      return problemNotice(
        context,
        Scope.of(context).sentences.ofAnswer(refused.code),
        message: refused.message,
        actions: actions,
      );
    }
    return Notice(
      context.say(news.words!),
      kind: news.kind,
      selectable: news.path,
      actions: actions,
    );
  }
}

/// A new password, typed twice, with the advice of docs/operator/vault.md#the-password. The core
/// decides whether it is accepted, and asks for a yes for a short one.
class NewPassword extends StatefulWidget {
  const NewPassword({
    required this.title,
    required this.about,
    required this.submit,
    required this.busy,
    required this.send,
    required this.ended,
    required this.cancel,
    super.key,
  });

  final Words title;
  final Words about;
  final Words submit;
  final Words busy;

  /// Gives the password to the core. Null is a person who gave up. It calls `forget` as soon as the
  /// password is not needed any more, if that is before the end.
  final Future<Answer?> Function(Map<String, Object> args, VoidCallback forget)
  send;

  /// Takes the answer when it is done, or when this is not there any more to show another.
  final ValueChanged<Answer> ended;
  final VoidCallback cancel;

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

  @override
  void initState() {
    super.initState();
    _goTo(_focus);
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
    final ended = widget.ended;
    final answer = await widget.send({
      'password': _password.text,
      'accepts-short': acceptsShort,
    }, _forget);
    if (answer is Done ||
        (answer is Refused && (!mounted || answer.isTheEnd))) {
      return ended(answer!);
    }
    if (!mounted) return;
    final isShort = answer is Refused && answer.code == 'short-password';
    if (!isShort) _forget();
    setState(() {
      _isBusy = false;
      _isShort = isShort;
      _refused = answer is Refused && !isShort ? answer : null;
    });
    _goTo(isShort ? _chooseFocus : _focus);
  }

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
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 18,
      children: [
        Heading(context.say(widget.title)),
        Prose(context.say(widget.about)),
        Bullets([text('choose-password'), text('no-recovery')]),
        PasswordField(
          label: context.say(Say.newPassword),
          controller: _password,
          focus: _focus,
          onChanged: _typed,
          isEnabled: !_isBusy,
          onSubmitted: FocusScope.of(context).nextFocus,
        ),
        _Length(_password.text.runes.length),
        PasswordField(
          label: context.say(Say.sameAgain),
          controller: _again,
          focus: _againFocus,
          onChanged: _typed,
          isEnabled: !_isBusy,
          onSubmitted: _send,
        ),
        if (_isDifferent)
          Notice(context.say(Say.notTheSame), kind: NoticeKind.problem),
        if (_refused case final refused?) refusedNotice(context, refused),
        if (_isShort)
          Notice(
            text('short-password'),
            kind: NoticeKind.warning,
            actions: [
              FilledButton(
                focusNode: _chooseFocus,
                onPressed: _chooseAnother,
                child: Text(context.say(Say.chooseAnother)),
              ),
              OutlinedButton(
                onPressed: () => _send(acceptsShort: true),
                child: Text(context.say(Say.keepShort)),
              ),
            ],
          )
        else
          Wrap(
            spacing: 12,
            runSpacing: 12,
            children: [
              FilledButton(
                onPressed:
                    _isBusy || _password.text.isEmpty || _again.text.isEmpty
                    ? null
                    : _send,
                child: Text(context.say(_isBusy ? widget.busy : widget.submit)),
              ),
              OutlinedButton(
                onPressed: _isBusy ? null : widget.cancel,
                child: Text(context.say(Say.cancel)),
              ),
            ],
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

/// For a forgotten password no proof can be asked, so the person types a word instead.
class _Reset extends StatefulWidget {
  const _Reset();

  @override
  State<_Reset> createState() => _ResetState();
}

class _ResetState extends State<_Reset> {
  final _word = TextEditingController();

  @override
  void initState() {
    super.initState();
    _word.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _word.dispose();
    super.dispose();
  }

  void _leave([bool isSure = false]) => Navigator.of(context).pop(isSure);

  @override
  Widget build(BuildContext context) {
    final word = context.say(Say.resetWord);
    final isRight = _word.text.trim().toLowerCase() == word;
    return Panel(
      title: context.say(Say.resetConfirm),
      escape: _leave,
      actions: [
        FilledButton(
          onPressed: isRight ? () => _leave(true) : null,
          child: Text(context.say(Say.setAside)),
        ),
        OutlinedButton(onPressed: _leave, child: Text(context.say(Say.cancel))),
      ],
      foot: [
        LabeledField(
          label: context.say(Say.typeWord.put('word', '"$word"')),
          child: TextField(
            controller: _word,
            autofocus: true,
            autocorrect: false,
            enableSuggestions: false,
            onSubmitted: (_) => isRight ? _leave(true) : null,
          ),
        ),
      ],
      children: [
        Bullets([for (final note in Say.resetNotes) context.say(note)]),
      ],
    );
  }
}

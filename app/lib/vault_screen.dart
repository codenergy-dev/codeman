import 'package:material_ui/material_ui.dart';

import 'confirmation.dart';
import 'core.dart';
import 'new_password.dart';
import 'page.dart';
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

  /// Does one thing at a time. The buttons stay enabled, since a disabled one loses the focus.
  Future<void> _do(Future<News?> Function() work) async {
    if (_isBusy) return;
    _isBusy = true;
    widget.news.value = null;
    widget.news.value = await work();
    _isBusy = false;
  }

  Future<News?> _create() async {
    final core = Scope.of(context).core;
    final answer = await openPage<Answer>(
      context,
      NewPassword(
        title: Say.createTitle,
        about: Say.createAbout,
        submit: Say.createTitle,
        busy: Say.creating,
        needs: VaultStatus.missing,
        send: (_, args, _) => core.ask('vault.create', args),
      ),
    );
    return _newsOf(answer, Say.created);
  }

  Future<News?> _change() async {
    const operation = 'vault.change-password';
    final answer = await openPage<Answer>(
      context,
      NewPassword(
        title: Say.changePageTitle,
        about: Say.changePageAbout,
        submit: Say.goOn,
        busy: Say.goOn,
        needs: VaultStatus.unlocked,
        step: const (1, 2),
        send: (context, args, forget) => confirmed(
          context,
          operation,
          args: args,
          asks: forget,
          step: const (2, 2),
          asked: (vault) => Asked(
            vault: vault,
            operation: operation,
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
      ),
    );
    return _newsOf(answer, Say.changed);
  }

  Future<News?> _unlock() async =>
      switch (await confirmed(context, 'vault.unlock')) {
        Done(result: {'older': true}) => const News(
          Say.older,
          kind: NoticeKind.warning,
        ),
        final answer => _newsOf(answer),
      };

  News? _newsOf(Answer? answer, [Words? done]) => switch (answer) {
    Done() when done != null => News(done),
    final Refused refused => News.refused(refused),
    _ => null,
  };

  Future<News?> _lock() async =>
      switch (await Scope.of(context).core.ask('vault.lock')) {
        Done() => null,
        _ => const News(Say.didNotLock, kind: NoticeKind.problem),
      };

  Future<News?> _reset() async {
    final core = Scope.of(context).core;
    if (await openPage<bool>(context, const _Reset()) != true) return null;
    return switch (await core.ask('vault.reset')) {
      Done(result: {'path': final String path}) => News(
        Say.wasSetAside,
        kind: NoticeKind.warning,
        path: path,
      ),
      final answer => _newsOf(answer),
    };
  }

  @override
  Widget build(BuildContext context) {
    final Scope(:core, :sentences) = Scope.of(context);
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
                _Part(
                  title: context.say(Say.missingTitle),
                  about: context.say(Say.missingAbout),
                  children: [
                    FilledButton(
                      onPressed: () => _do(_create),
                      child: Text(context.say(Say.create)),
                    ),
                  ],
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
                _Part(
                  title: context.say(Say.changeTitle),
                  about: context.say(Say.changeAbout),
                  level: 3,
                  children: [
                    OutlinedButton(
                      onPressed: () => _do(_change),
                      child: Text(context.say(Say.change)),
                    ),
                  ],
                ),
                _resetPart(context, isDamaged: false),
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

/// The page that sets the vault aside. For a forgotten password no proof can be asked, so the
/// person types a word instead.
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

  void _leave([bool isSure = false]) => leavePage(context, isSure);

  @override
  Widget build(BuildContext context) {
    final word = context.say(Say.resetWord);
    final isRight = _word.text.trim().toLowerCase() == word;
    return FlowPage(
      title: context.say(Say.resetConfirm),
      leave: (_) => _leave(),
      actions: [
        FilledButton(
          onPressed: isRight ? () => _leave(true) : null,
          child: Text(context.say(Say.setAside)),
        ),
      ],
      foot: [
        LabeledField(
          label: context.say(Say.typeWord.put('word', '"$word"')),
          child: TextField(
            controller: _word,
            autofocus: true,
            autocorrect: false,
            enableSuggestions: false,
            // Enter does not take the focus away from a word that is not right.
            onEditingComplete: () {},
            onSubmitted: (_) => isRight ? _leave(true) : null,
          ),
        ),
      ],
      children: [
        Prose(context.say(Say.resetPageAbout)),
        Bullets([for (final note in Say.resetNotes) context.say(note)]),
      ],
    );
  }
}

import 'dart:async';

import 'package:material_ui/material_ui.dart';

import 'catalogue.dart';
import 'checkup.dart';
import 'core.dart';
import 'look.dart';
import 'news.dart';
import 'report.dart';
import 'scope.dart';
import 'sentences.dart';
import 'setup.dart';
import 'setup_diagram.dart';
import 'setup_list.dart';
import 'symbols.dart';
import 'unit_page.dart';
import 'unit_sign.dart';
import 'words.dart';

/// The Integrations screen: whether everything is right, what to do first, and the whole setup. See
/// docs/operator/mac-app.md#the-integrations-screen.
class IntegrationsScreen extends StatefulWidget {
  const IntegrationsScreen({
    required this.news,
    required this.goToVault,
    super.key,
  });

  final ValueNotifier<News?> news;
  final VoidCallback goToVault;

  @override
  State<IntegrationsScreen> createState() => _IntegrationsScreenState();
}

class _IntegrationsScreenState extends State<IntegrationsScreen> {
  bool _isBusy = false;
  Lens _lens = Lens.problems;

  bool _wasRunning = false;
  Checkup? _followed;

  Checkup get _checkup => _followed!;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_followed != null) return;
    _followed = Scope.of(context).checkup..addListener(_follow);
    _wasRunning = _checkup.isRunning;
  }

  @override
  void dispose() {
    _checkup.removeListener(_follow);
    super.dispose();
  }

  /// What a check says as it starts and ends is at the top.
  void _follow() {
    if (_checkup.isRunning == _wasRunning) return;
    _wasRunning = _checkup.isRunning;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) Scrollable.maybeOf(context)?.position.jumpTo(0);
    });
  }

  /// The button stays enabled, since a disabled one loses the focus.
  Future<void> _unlock({VoidCallback? then}) async {
    if (_isBusy) return;
    _isBusy = true;
    widget.news.value = null;
    widget.news.value = await unlocked(context, then: then);
    _isBusy = false;
  }

  /// Checks. A locked vault opens first, on its own page, and then the check goes on by itself:
  /// the person asked for it.
  void _check() {
    void run() => unawaited(_checkup.run());
    final isUnlocked =
        Scope.of(context).core.value.status == VaultStatus.unlocked;
    isUnlocked ? run() : unawaited(_unlock(then: run));
  }

  @override
  Widget build(BuildContext context) {
    final core = Scope.of(context).core;
    return ListenableBuilder(
      listenable: Listenable.merge([core, _checkup, widget.news]),
      builder: (context, _) => Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        spacing: 24,
        children: [
          Heading(context.say(Say.integrations), level: 1),
          if (widget.news.value case final news?)
            NewsNotice(news, dismiss: () => widget.news.value = null),
          ..._state(context, core.value.status),
        ],
      ),
    );
  }

  /// The state of the vault, when there is something to do or to know about it, and the result.
  List<Widget> _state(BuildContext context, VaultStatus status) {
    final isOpen = status == VaultStatus.unlocked;
    final isLocked = status == VaultStatus.locked;
    return [
      if (isLocked && !_checkup.hasAny)
        _Step(
          title: Say.lockedTitle,
          about: Say.lockedForCheck,
          action: Say.unlock,
          act: _unlock,
        )
      else if (status == VaultStatus.starting)
        Prose(context.say(Say.starting))
      else if (!isOpen && !isLocked)
        _Step(
          title: switch (status) {
            VaultStatus.missing => Say.missingTitle,
            VaultStatus.unusable => Say.vaultUnusable,
            _ => Say.notWorking,
          },
          about: status == VaultStatus.missing
              ? Say.missingForCheck
              : Say.unusableForCheck,
          action: Say.goToVault,
          act: widget.goToVault,
        ),
      if (isOpen || _checkup.hasAny)
        ..._result(
          context,
          isLocked: isLocked,
          check: isOpen || isLocked ? _check : null,
        ),
    ];
  }

  /// [check] is null while nothing can be checked.
  List<Widget> _result(
    BuildContext context, {
    required bool isLocked,
    required VoidCallback? check,
  }) {
    final setup = _checkup.setup;
    return [
      if (_checkup.isRunning)
        _Checking(_checkup)
      else if (_checkup.refused case final refused?)
        _Failed(refused, hasEarlier: setup != null, again: check),
      if (setup == null) ...[
        if (!_checkup.isRunning && _checkup.refused == null)
          _Step(
            title: Say.notCheckedTitle,
            about: Say.checkAbout,
            action: Say.check,
            act: _check,
          ),
      ] else if (setup.isNothingConnected) ...[
        const _Step(
          title: Say.nothingConnected,
          about: Say.nothingConnectedAbout,
        ),
        _Checked(setup, again: _checkup.isRunning ? null : check),
        if (isLocked && !_checkup.isRunning) const ReadBefore(),
      ] else ...[
        Wrap(
          spacing: 32,
          runSpacing: 14,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            _Answer(setup),
            _Checked(
              setup,
              // A check that runs, or did not end, has a button of its own.
              again: _checkup.isRunning || _checkup.refused != null
                  ? null
                  : check,
            ),
          ],
        ),
        if (isLocked && !_checkup.isRunning) const ReadBefore(),
        if (setup.toFix.firstOrNull case (final unit, final found))
          _First(setup, unit, found),
        const Divider(height: 1),
        _Whole(
          setup,
          lens: _lens,
          choose: (lens) => setState(() => _lens = lens),
        ),
        Prose(context.say(Say.whatNobodySees), isSoft: true),
      ],
    ];
  }
}

/// A state, with the one thing to do about it.
class _Step extends StatelessWidget {
  const _Step({
    required this.title,
    required this.about,
    this.action,
    this.act,
  });

  final Words title;
  final Words about;
  final Words? action;
  final VoidCallback? act;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    spacing: 10,
    children: [
      Heading(context.say(title)),
      Prose(context.say(about)),
      if (action case final action?) ...[
        const SizedBox(height: 4),
        FilledButton(onPressed: act, child: Text(context.say(action))),
      ],
    ],
  );
}

/// How far a check went, with a way to stop it.
class _Checking extends StatelessWidget {
  const _Checking(this.checkup);

  final Checkup checkup;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final progress = checkup.progress;
    final line = progress == null
        ? Say.checkingStart
        : Say.checkingRepository
              .put('organization', progress.organization)
              .put('number', '${progress.repository}')
              .put('all', '${progress.of}');
    return Semantics(
      container: true,
      explicitChildNodes: true,
      child: Container(
        constraints: const BoxConstraints(maxWidth: 680),
        width: double.infinity,
        padding: const EdgeInsets.fromLTRB(18, 16, 18, 18),
        decoration: BoxDecoration(
          color: palette.card,
          border: Border.all(color: palette.line),
          borderRadius: corners,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          spacing: 12,
          children: [
            Heading(context.say(Say.checkingTitle)),
            Text(context.say(line)),
            if (progress != null && progress.of > 0)
              ExcludeSemantics(child: _Bar(progress.repository / progress.of)),
            if ((progress?.of ?? 0) > 5)
              Text(
                context.say(Say.checkingSlow),
                style: context.texts.bodySmall,
              ),
            if (checkup.setup != null)
              Text(
                context.say(Say.earlierBelow),
                style: context.texts.bodySmall,
              ),
            OutlinedButton(
              onPressed: () => unawaited(checkup.stop()),
              child: Text(context.say(Say.stop)),
            ),
          ],
        ),
      ),
    );
  }
}

class _Bar extends StatelessWidget {
  const _Bar(this.part);

  /// From 0 to 1.
  final double part;

  @override
  Widget build(BuildContext context) => Container(
    height: 8,
    decoration: BoxDecoration(
      border: Border.all(color: context.palette.soft),
      borderRadius: corners,
    ),
    child: FractionallySizedBox(
      alignment: Alignment.centerLeft,
      widthFactor: part.clamp(0, 1),
      child: ColoredBox(color: context.palette.accent),
    ),
  );
}

class _Failed extends StatelessWidget {
  const _Failed(this.refused, {required this.hasEarlier, required this.again});

  final Refused refused;
  final bool hasEarlier;
  final VoidCallback? again;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    spacing: 14,
    children: [
      Heading(context.say(Say.checkFailed)),
      refused.code == 'locked'
          ? Notice(context.say(Say.lockedMeanwhile), kind: NoticeKind.warning)
          : refusedNotice(context, refused),
      if (hasEarlier)
        Text(context.say(Say.earlierBelow), style: context.texts.bodySmall),
      if (again case final again?)
        FilledButton(onPressed: again, child: Text(context.say(Say.tryAgain))),
    ],
  );
}

/// Whether everything is right, before anything else.
class _Answer extends StatelessWidget {
  const _Answer(this.setup);

  final Setup setup;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    int count(Status status) => setup.counts[status] ?? 0;
    final problems = count(Status.problem);
    final warnings = count(Status.warning);
    final untold = count(Status.cannotTell);
    final (icon, color) = problems > 0
        ? (Symbols.error, palette.problem)
        : warnings > 0
        ? (Symbols.warning, palette.problem)
        : untold > 0
        ? (Symbols.help, palette.soft)
        : (Symbols.checkCircle, palette.accent);
    return Semantics(
      container: true,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        spacing: 8,
        children: [
          Row(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            spacing: 10,
            children: [
              Icon(icon, size: 28, fill: 1, color: color),
              Flexible(
                child: Heading(
                  context.say(
                    problems == 0
                        ? Say.noProblem
                        : counted(problems, Say.oneToFix, Say.manyToFix),
                  ),
                ),
              ),
            ],
          ),
          Wrap(
            spacing: 18,
            runSpacing: 6,
            children: [
              if (warnings > 0)
                Sign(
                  Symbols.warning,
                  context.say(
                    counted(warnings, Say.oneWarning, Say.manyWarnings),
                  ),
                  palette.problem,
                ),
              if (untold > 0)
                Sign(
                  Symbols.help,
                  context.say(Say.untold.put('count', '$untold')),
                  palette.soft,
                ),
              if (setup.notConnected.isNotEmpty)
                Sign(
                  Symbols.removeCircle,
                  context.say(
                    Say.notConnectedNames.put(
                      'names',
                      [for (final service in setup.notConnected) service.title]
                          .join(', '),
                    ),
                  ),
                  palette.soft,
                ),
            ],
          ),
        ],
      ),
    );
  }
}

/// The first thing to fix, with the way to its page.
class _First extends StatelessWidget {
  const _First(this.setup, this.unit, this.found);

  final Setup setup;
  final Unit unit;
  final Found found;

  @override
  Widget build(BuildContext context) {
    final catalogue = Scope.of(context).catalogue;
    final palette = context.palette;
    final Found(:finding, :places) = found;
    final isProblem = finding.status == Status.problem;
    final where = [
      context.say(unit.fullName),
      if (places.isNotEmpty && unit.part != Part.repository)
        context.say(listed(places, most: 2)),
    ];
    return Semantics(
      container: true,
      explicitChildNodes: true,
      child: Container(
        constraints: const BoxConstraints(maxWidth: 680),
        width: double.infinity,
        padding: const EdgeInsets.fromLTRB(18, 16, 18, 18),
        decoration: BoxDecoration(
          color: palette.card,
          border: Border.all(color: palette.problem, width: 1.5),
          borderRadius: corners,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          spacing: 6,
          children: [
            Text(
              context.say(isProblem ? Say.startHere : Say.deservesALook),
              style: context.texts.labelMedium!.copyWith(
                color: palette.problem,
              ),
            ),
            Heading(context.say(catalogue.title(finding)), level: 3),
            PathText(context.say(catalogue.sentence(finding))),
            PathText(where.join(' — '), style: context.texts.bodySmall),
            const SizedBox(height: 6),
            FilledButton(
              onPressed: () => unawaited(openUnit(context, setup, unit)),
              child: Text(context.say(Say.howToFix)),
            ),
          ],
        ),
      ),
    );
  }
}

class _Checked extends StatelessWidget {
  const _Checked(this.setup, {required this.again});

  final Setup setup;

  final VoidCallback? again;

  @override
  Widget build(BuildContext context) => Wrap(
    spacing: 16,
    runSpacing: 8,
    crossAxisAlignment: WrapCrossAlignment.center,
    children: [
      CheckedAt(setup.checked),
      if (again case final again?)
        OutlinedButton(
          onPressed: again,
          child: Text(context.say(Say.checkAgain)),
        ),
    ],
  );
}

/// The whole setup, as the person chose to see it.
class _Whole extends StatelessWidget {
  const _Whole(this.setup, {required this.lens, required this.choose});

  final Setup setup;
  final Lens lens;
  final ValueChanged<Lens> choose;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, constraints) {
      final Scope(:look, :setLook) = Scope.of(context);
      final needed = SetupDiagram.widthOf(context);
      final fits = constraints.maxWidth >= needed;
      final view = look.view ?? (fits ? SetupView.diagram : SetupView.list);
      return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        spacing: 22,
        children: [
          Wrap(
            spacing: 32,
            runSpacing: 16,
            children: [
              _Control(
                Say.showAs,
                (label) => Choice(
                  label: label,
                  chosen: view,
                  choose: (view) => setLook(look.copyWith(view: view)),
                  options: [
                    (
                      SetupView.diagram,
                      context.say(Say.diagram),
                      Symbols.accountTree,
                    ),
                    (SetupView.list, context.say(Say.list), Symbols.list),
                  ],
                ),
              ),
              _Control(
                Say.highlight,
                (label) => Choice(
                  label: label,
                  chosen: lens,
                  choose: choose,
                  options: [
                    for (final lens in Lens.values)
                      (lens, context.say(lens.title), null),
                  ],
                ),
              ),
            ],
          ),
          switch (view) {
            SetupView.list => SetupList(setup: setup, lens: lens),
            SetupView.diagram when fits => SetupDiagram(
              setup: setup,
              lens: lens,
            ),
            SetupView.diagram => _Sideways(
              SetupDiagram(setup: setup, lens: lens),
            ),
          },
        ],
      );
    },
  );
}

class _Control extends StatelessWidget {
  const _Control(this.label, this.choice);

  final Words label;
  final Widget Function(String label) choice;

  @override
  Widget build(BuildContext context) {
    final text = context.say(label);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 6,
      children: [
        ExcludeSemantics(child: Text(text, style: context.texts.labelMedium)),
        choice(text),
      ],
    );
  }
}

/// A diagram that was chosen where it does not fit.
class _Sideways extends StatefulWidget {
  const _Sideways(this.child);

  final Widget child;

  @override
  State<_Sideways> createState() => _SidewaysState();
}

class _SidewaysState extends State<_Sideways> {
  final _controller = ScrollController();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scrollbar(
    controller: _controller,
    thumbVisibility: true,
    child: SingleChildScrollView(
      controller: _controller,
      scrollDirection: Axis.horizontal,
      // Room for the bar, and for the ring of the focus.
      padding: const EdgeInsets.fromLTRB(6, 6, 6, 18),
      child: widget.child,
    ),
  );
}

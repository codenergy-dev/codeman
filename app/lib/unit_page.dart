import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'catalogue.dart';
import 'core.dart';
import 'look.dart';
import 'page.dart';
import 'report.dart';
import 'scope.dart';
import 'sentences.dart';
import 'setup.dart';
import 'symbols.dart';
import 'unit_sign.dart';
import 'words.dart';

/// Opens the page of a unit.
Future<void> openUnit(BuildContext context, Setup setup, Unit unit) =>
    openPage<void>(context, _UnitPage(setup, unit));

/// What a unit is, what was found in it, and how to fix it. See
/// docs/operator/mac-app.md#the-page-of-a-unit.
class _UnitPage extends StatelessWidget {
  const _UnitPage(this.setup, this.unit);

  final Setup setup;
  final Unit unit;

  @override
  Widget build(BuildContext context) {
    final catalogue = Scope.of(context).catalogue;
    final toFix = [
      ...unit.having(Status.problem),
      ...unit.having(Status.warning),
    ];
    // A check that is good only in some places is not in this list.
    final notGood = {
      for (final Found(:finding) in unit.found)
        if (finding.status != Status.good) finding.check,
    };
    final good = {
      for (final Found(:finding) in unit.having(Status.good))
        if (!notGood.contains(finding.check))
          context.say(catalogue.title(finding)),
    };
    final dependsOn = setup.dependsOn(unit);
    final neededBy = setup.neededBy(unit);
    return ReadPage(
      title: context.say(unit.fullName),
      children: [
        UnitSign(unit),
        _Read(setup.checked),
        Prose(context.say(unit.about)),
        for (final found in toFix) _Fix(found),
        if (unit.part != Part.connection) ..._untold(context, catalogue),
        if (good.isNotEmpty)
          _Section(Say.whatIsGood, [
            for (final title in good)
              _Line(Symbols.checkCircle, context.palette.accent, title),
          ]),
        if (dependsOn.isNotEmpty)
          _Section(Say.dependsOn, [_Units(setup, dependsOn)]),
        if (neededBy.isNotEmpty)
          _Section(Say.neededBy, [_Units(setup, neededBy)]),
        if (unit.repositories.isNotEmpty)
          _Section(Say.whichOnes, [Bullets(unit.repositories)]),
      ],
    );
  }

  /// What could not be told. One reason often leaves several checks without an answer.
  List<Widget> _untold(BuildContext context, Catalogue catalogue) {
    final byReason = <String, List<Found>>{};
    for (final found in unit.having(Status.cannotTell)) {
      final Found(:finding, :places) = found;
      final reason = '${context.say(catalogue.sentence(finding))} $places';
      byReason.putIfAbsent(reason, () => []).add(found);
    }
    if (byReason.isEmpty) return const [];
    return [
      _Section(Say.cannotTell, [
        for (final some in byReason.values) _Untold(some),
      ]),
    ];
  }
}

/// When all of this was read, and that the vault is locked since.
class _Read extends StatelessWidget {
  const _Read(this.checked);

  final DateTime checked;

  @override
  Widget build(BuildContext context) => ValueListenableBuilder(
    valueListenable: Scope.of(context).core,
    builder: (context, state, _) => Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 8,
      children: [
        CheckedAt(checked),
        if (state.status != VaultStatus.unlocked) const ReadBefore(),
      ],
    ),
  );
}

class _Section extends StatelessWidget {
  const _Section(this.title, this.children);

  final Words title;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 14),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 10,
      children: [Heading(context.say(title), level: 3), ...children],
    ),
  );
}

class _Line extends StatelessWidget {
  const _Line(this.icon, this.color, this.text, {this.more = const []});

  final IconData icon;
  final Color color;
  final String text;
  final List<Widget> more;

  @override
  Widget build(BuildContext context) => Row(
    crossAxisAlignment: CrossAxisAlignment.start,
    spacing: 9,
    children: [
      Padding(
        padding: const EdgeInsets.only(top: 2),
        child: Icon(icon, size: 20, fill: 1, color: color),
      ),
      Expanded(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          spacing: 6,
          children: [PathText(text), ...more],
        ),
      ),
    ],
  );
}

/// The units that this one links to, each with its state.
class _Units extends StatelessWidget {
  const _Units(this.setup, this.units);

  final Setup setup;
  final List<Unit> units;

  @override
  Widget build(BuildContext context) => Wrap(
    spacing: 10,
    runSpacing: 10,
    children: [
      for (final unit in units)
        MergeSemantics(
          child: OutlinedButton(
            onPressed: () => unawaited(openUnit(context, setup, unit)),
            child: _name(context, unit),
          ),
        ),
    ],
  );

  Widget _name(BuildContext context, Unit unit) {
    final (icon, words, color) = signOf(context, unit);
    return Row(
      mainAxisSize: MainAxisSize.min,
      spacing: 8,
      children: [
        Icon(
          icon,
          size: 19,
          fill: 1,
          color: color,
          semanticLabel: context.say(words),
        ),
        Flexible(child: Text(context.say(unit.fullName))),
      ],
    );
  }
}

/// A problem or a warning: what was found, where, what it causes and how to fix it.
class _Fix extends StatelessWidget {
  const _Fix(this.found);

  final Found found;

  @override
  Widget build(BuildContext context) {
    final catalogue = Scope.of(context).catalogue;
    final palette = context.palette;
    final Found(:finding, :places) = found;
    final isProblem = finding.status == Status.problem;
    return Semantics(
      container: true,
      explicitChildNodes: true,
      child: Container(
        width: double.infinity,
        margin: const EdgeInsets.only(top: 6),
        padding: const EdgeInsets.fromLTRB(18, 16, 18, 18),
        decoration: BoxDecoration(
          color: palette.card,
          border: Border.all(color: palette.problem, width: 1.5),
          borderRadius: corners,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          spacing: 14,
          children: [
            Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 6,
              children: [
                Sign(
                  isProblem ? Symbols.error : Symbols.warning,
                  context.say(isProblem ? Say.problem : Say.warning),
                  palette.problem,
                ),
                Heading(context.say(catalogue.title(finding)), level: 3),
                PathText(context.say(catalogue.sentence(finding))),
              ],
            ),
            if (places.isNotEmpty)
              _Labeled(Say.where, [PathText(context.say(listed(places)))]),
            _Labeled(Say.whatItCauses, [
              Text(context.say(catalogue.causes(finding))),
            ]),
            _Labeled(Say.fix, [
              _Copied(catalogue.docs(finding), Say.copyAddress),
            ]),
            if (finding.command case final command?) ...[
              if (finding.source case final source?)
                _Labeled(Say.script, [_Copied(source, Say.copyAddress)]),
              _Labeled(Say.command, [_Copied(command, Say.copyCommand)]),
            ],
          ],
        ),
      ),
    );
  }
}

class _Labeled extends StatelessWidget {
  const _Labeled(this.label, this.children);

  final Words label;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    spacing: 4,
    children: [
      Text(context.say(label), style: context.texts.labelMedium),
      ...children,
    ],
  );
}

/// Checks without an answer, for the same reason.
class _Untold extends StatelessWidget {
  const _Untold(this.some);

  final List<Found> some;

  @override
  Widget build(BuildContext context) {
    final catalogue = Scope.of(context).catalogue;
    final Found(:finding, :places) = some.first;
    final titles = {
      for (final one in some) context.say(catalogue.title(one.finding)),
    };
    final about = [
      titles.join(', '),
      if (places.isNotEmpty) context.say(listed(places)),
    ];
    return _Line(
      Symbols.help,
      context.palette.soft,
      context.say(catalogue.sentence(finding)),
      more: [
        PathText(about.join(' — '), style: context.texts.bodySmall),
        // A reason that any check may have says all that there is to say.
        if (!catalogue.isReason(finding))
          _Copied(catalogue.docs(finding), Say.copyAddress),
      ],
    );
  }
}

/// An address or a command, with a button that copies it whole. Nothing here opens a browser.
class _Copied extends StatefulWidget {
  const _Copied(this.text, this.copy);

  final String text;
  final Words copy;

  @override
  State<_Copied> createState() => _CopiedState();
}

class _CopiedState extends State<_Copied> {
  bool _isCopied = false;

  Future<void> _copy() async {
    await Clipboard.setData(ClipboardData(text: widget.text));
    if (mounted) setState(() => _isCopied = true);
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    spacing: 8,
    children: [
      PathText(shownText(widget.text), style: context.texts.bodySmall),
      OutlinedButton(
        onPressed: _copy,
        child: Row(
          mainAxisSize: MainAxisSize.min,
          spacing: 8,
          children: [
            Icon(
              _isCopied ? Symbols.checkCircle : Symbols.contentCopy,
              size: 19,
              color: context.palette.accent,
            ),
            Flexible(
              child: Semantics(
                liveRegion: _isCopied,
                child: Text(context.say(_isCopied ? Say.copied : widget.copy)),
              ),
            ),
          ],
        ),
      ),
    ],
  );
}

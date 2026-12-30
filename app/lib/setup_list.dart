import 'dart:async';

import 'package:material_ui/material_ui.dart';

import 'look.dart';
import 'report.dart';
import 'scope.dart';
import 'setup.dart';
import 'symbols.dart';
import 'unit_page.dart';
import 'unit_sign.dart';
import 'words.dart';

/// The setup as lines: what stands out first, then the rest by service. It has the units of the
/// diagram, and can show every repository.
class SetupList extends StatefulWidget {
  const SetupList({required this.setup, required this.lens, super.key});

  final Setup setup;
  final Lens lens;

  @override
  State<SetupList> createState() => _SetupListState();
}

class _SetupListState extends State<SetupList> {
  bool _showsEach = false;

  @override
  Widget build(BuildContext context) {
    final SetupList(:setup, :lens) = widget;
    final first = lens.of(setup);
    final hasGroups = setup.units.any((unit) => unit.repositories.isNotEmpty);
    final areGrouped = setup.each.length > 1 && hasGroups;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 22,
      children: [
        if (first.isNotEmpty)
          _lines(context, context.say(lens.title), first, isFirst: true),
        for (final block in setup.blocks) ...[
          if (block.units.where((unit) => !first.contains(unit)).toList()
              case final rest when rest.isNotEmpty)
            _lines(context, block.service.title, rest),
          if (block.service == Service.github && areGrouped) ...[
            OutlinedButton(
              onPressed: () => setState(() => _showsEach = !_showsEach),
              child: Text(
                context.say(
                  _showsEach ? Say.fewerRepositories : Say.everyRepository,
                ),
              ),
            ),
            if (_showsEach)
              _lines(context, context.say(Say.repositories), setup.each),
          ],
        ],
      ],
    );
  }

  Widget _lines(
    BuildContext context,
    String title,
    List<Unit> units, {
    bool isFirst = false,
  }) {
    final palette = context.palette;
    return Semantics(
      container: true,
      explicitChildNodes: true,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 8,
        children: [
          Heading(title, level: 3),
          Container(
            decoration: BoxDecoration(
              color: palette.card,
              border: Border.all(color: palette.line),
              borderRadius: corners,
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                for (final (index, unit) in units.indexed) ...[
                  if (index > 0) const Divider(height: 1),
                  _Row(
                    unit,
                    // What stands out is out of its block, so it says which one it is of.
                    isOutside: isFirst,
                    step: isFirst && widget.lens == Lens.run ? unit.step : null,
                    open: () =>
                        unawaited(openUnit(context, widget.setup, unit)),
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _Row extends StatelessWidget {
  const _Row(
    this.unit, {
    required this.isOutside,
    required this.step,
    required this.open,
  });

  final Unit unit;
  final bool isOutside;
  final int? step;
  final VoidCallback open;

  @override
  Widget build(BuildContext context) => MergeSemantics(
    child: Padding(
      padding: const EdgeInsets.all(4),
      child: TextButton(
        onPressed: open,
        style: TextButton.styleFrom(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
        ),
        child: Row(
          spacing: 12,
          children: [
            if (step case final step?) StepNumber(step),
            Expanded(
              child: Wrap(
                alignment: WrapAlignment.spaceBetween,
                crossAxisAlignment: WrapCrossAlignment.center,
                spacing: 20,
                runSpacing: 2,
                children: [
                  PathText(context.say(isOutside ? unit.fullName : unit.name)),
                  UnitSign(unit),
                ],
              ),
            ),
            const Icon(Symbols.chevronRight, size: 20),
          ],
        ),
      ),
    ),
  );
}

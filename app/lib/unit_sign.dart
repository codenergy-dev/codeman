import 'package:material_ui/material_ui.dart';

import 'report.dart';
import 'scope.dart';
import 'sentences.dart';
import 'setup.dart';
import 'symbols.dart';
import 'words.dart';

/// The icon, the words and the color of a unit's state. The last two that are not problems have
/// the color of text that matters less, so that "cannot tell" is never taken for good.
(IconData, Words, Color) signOf(BuildContext context, Unit unit) {
  final palette = context.palette;
  int count(Status status) => unit.having(status).length;
  return switch (unit.condition) {
    Condition.problem => (
      Symbols.error,
      counted(count(Status.problem), Say.oneProblem, Say.manyProblems),
      palette.problem,
    ),
    Condition.warning => (
      Symbols.warning,
      counted(count(Status.warning), Say.oneWarning, Say.manyWarnings),
      palette.problem,
    ),
    Condition.waiting => (Symbols.warning, Say.waits, palette.problem),
    Condition.cannotTell => (
      Symbols.help,
      unit.group != null
          ? Say.cannotTell
          : Say.untold.put('count', '${count(Status.cannotTell)}'),
      palette.soft,
    ),
    Condition.nothing => (
      Symbols.removeCircle,
      unit.part == Part.connection ? Say.notConnected : Say.nothingToCheck,
      palette.soft,
    ),
    Condition.good => (Symbols.checkCircle, Say.good, palette.accent),
  };
}

/// The words for how many there are, which differ for one.
Words counted(int count, Words one, Words many) =>
    count == 1 ? one : many.put('count', '$count');

/// How a unit is, on one line.
class UnitSign extends StatelessWidget {
  const UnitSign(this.unit, {super.key});

  final Unit unit;

  @override
  Widget build(BuildContext context) {
    final (icon, words, color) = signOf(context, unit);
    return Row(
      mainAxisSize: MainAxisSize.min,
      spacing: 5,
      children: [
        Icon(icon, size: 17, fill: 1, color: color),
        Flexible(
          child: Text(
            context.say(words),
            style: context.texts.bodySmall!.copyWith(
              color: context.palette.ink,
              height: 1.3,
            ),
          ),
        ),
      ],
    );
  }
}

/// That a result stays though the vault is locked.
class ReadBefore extends StatelessWidget {
  const ReadBefore({super.key});

  @override
  Widget build(BuildContext context) => Semantics(
    container: true,
    liveRegion: true,
    child: Sign(
      Symbols.lock,
      context.say(Say.readBefore),
      context.palette.soft,
    ),
  );
}

/// The place of a unit in the path of a run.
class StepNumber extends StatelessWidget {
  const StepNumber(this.number, {super.key});

  final int number;

  @override
  Widget build(BuildContext context) => Container(
    width: 24 * MediaQuery.textScalerOf(context).scale(1),
    padding: const EdgeInsets.symmetric(vertical: 2),
    decoration: BoxDecoration(
      color: context.palette.accent,
      borderRadius: BorderRadius.circular(20),
    ),
    child: Text(
      '$number',
      semanticsLabel: context.say(Say.stepOf.put('number', '$number')),
      textAlign: TextAlign.center,
      style: context.texts.labelMedium!.copyWith(
        color: context.palette.onAccent,
        height: 1.4,
      ),
    ),
  );
}

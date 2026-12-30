import 'package:flutter/semantics.dart';
import 'package:material_ui/material_ui.dart';

import 'catalogue.dart';
import 'checkup.dart';
import 'core.dart';
import 'look.dart';
import 'sentences.dart';
import 'symbols.dart';
import 'words.dart';

/// What every screen uses: the core, the sentences, and how the app looks and speaks.
class Scope extends InheritedWidget {
  const Scope({
    required this.core,
    required this.sentences,
    required this.catalogue,
    required this.checkup,
    required this.language,
    required this.look,
    required this.setLook,
    required super.child,
    super.key,
  });

  final Core core;
  final Sentences sentences;
  final Catalogue catalogue;
  final Checkup checkup;

  /// The one that the app speaks, chosen by the person or by the system.
  final Language language;
  final Look look;
  final ValueChanged<Look> setLook;

  static Scope of(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<Scope>()!;

  @override
  bool updateShouldNotify(Scope old) =>
      old.language != language || old.look != look;
}

extension Speaking on BuildContext {
  String say(Words words) => words.of(Scope.of(this).language);

  Palette get palette => Theme.of(this).extension<Colorful>()!.palette;

  TextTheme get texts => Theme.of(this).textTheme;

  /// The hour of a moment, by the system's clock of 12 or 24 hours.
  String hourOf(DateTime moment) =>
      MaterialLocalizations.of(this).formatTimeOfDay(
        TimeOfDay.fromDateTime(moment.toLocal()),
        alwaysUse24HourFormat: MediaQuery.alwaysUse24HourFormatOf(this),
      );
}

/// When a result was read, with the day once it is not today.
class CheckedAt extends StatelessWidget {
  const CheckedAt(this.moment, {super.key});

  final DateTime moment;

  @override
  Widget build(BuildContext context) {
    final time = context.hourOf(moment);
    final day = moment.toLocal();
    return Text(
      context.say(
        DateUtils.isSameDay(day, DateTime.now())
            ? Say.checkedAt.put('time', time)
            : Say.checkedOn
                  .put(
                    'date',
                    MaterialLocalizations.of(context).formatMediumDate(day),
                  )
                  .put('time', time),
      ),
      style: context.texts.bodySmall,
    );
  }
}

/// A title, which a screen reader can jump to.
class Heading extends StatelessWidget {
  const Heading(this.text, {this.level = 2, super.key});

  final String text;
  final int level;

  @override
  Widget build(BuildContext context) => Semantics(
    header: true,
    headingLevel: level,
    child: Text(
      text,
      style: switch (level) {
        1 => context.texts.headlineLarge,
        2 => context.texts.headlineMedium,
        _ => context.texts.headlineSmall,
      },
    ),
  );
}

/// A line of running text, no wider than is easy to read.
class Prose extends StatelessWidget {
  const Prose(this.text, {this.isSoft = false, super.key});

  final String text;
  final bool isSoft;

  @override
  Widget build(BuildContext context) => ConstrainedBox(
    constraints: const BoxConstraints(maxWidth: 640),
    child: Text(
      text,
      style: isSoft ? TextStyle(color: context.palette.soft) : null,
    ),
  );
}

/// Text with an address or a name, which may go on in the next line after any of its signs.
/// Flutter breaks a line only at a space or a hyphen, and then in the middle of a word.
class PathText extends StatelessWidget {
  const PathText(this.text, {this.style, super.key});

  final String text;
  final TextStyle? style;

  @override
  Widget build(BuildContext context) => Text(
    text.replaceAllMapped(RegExp('[-/._?=&]'), (match) => '${match[0]}\u200b'),
    semanticsLabel: text,
    style: style,
  );
}

class Bullets extends StatelessWidget {
  const Bullets(this.lines, {super.key});

  final List<String> lines;

  @override
  Widget build(BuildContext context) => ConstrainedBox(
    constraints: const BoxConstraints(maxWidth: 640),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 6,
      children: [
        for (final line in lines)
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              ExcludeSemantics(
                child: Text(
                  '•',
                  style: TextStyle(color: context.palette.accent),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(child: Text(line)),
            ],
          ),
      ],
    ),
  );
}

/// How something is, with an icon, words and a color: never the color alone.
class Sign extends StatelessWidget {
  const Sign(this.icon, this.text, this.color, {super.key});

  final IconData icon;
  final String text;
  final Color color;

  @override
  Widget build(BuildContext context) => Row(
    mainAxisSize: MainAxisSize.min,
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Icon(icon, size: 20, fill: 1, color: color),
      const SizedBox(width: 6),
      Flexible(child: Text(text, style: context.texts.labelMedium)),
    ],
  );
}

enum NoticeKind { good, warning, problem }

/// A box that asks for attention. A screen reader says it as it appears.
class Notice extends StatelessWidget {
  const Notice(
    this.text, {
    this.kind = NoticeKind.good,
    this.detail,
    this.selectable,
    this.actions = const [],
    super.key,
  });

  final String text;
  final NoticeKind kind;

  /// What the core said, in English, when it says more than [text].
  final String? detail;

  /// Something to copy, such as the path of a file.
  final String? selectable;
  final List<Widget> actions;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final color = kind == NoticeKind.good ? palette.accent : palette.problem;
    return Semantics(
      container: true,
      liveRegion: true,
      child: Container(
        constraints: const BoxConstraints(maxWidth: 680),
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
        decoration: BoxDecoration(
          color: palette.card,
          border: Border.all(color: color, width: 1.5),
          borderRadius: corners,
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.only(top: 1),
              child: Icon(
                switch (kind) {
                  NoticeKind.good => Symbols.checkCircle,
                  NoticeKind.warning => Symbols.warning,
                  NoticeKind.problem => Symbols.error,
                },
                fill: 1,
                color: color,
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                spacing: 10,
                children: [
                  Text(text),
                  if (detail case final detail?)
                    Text(
                      '${context.say(Say.detail)}: $detail',
                      style: context.texts.bodySmall,
                    ),
                  if (selectable case final path?)
                    SelectableText(path, style: context.texts.bodySmall),
                  if (actions.isNotEmpty)
                    Wrap(spacing: 12, runSpacing: 10, children: actions),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// The words of a problem, or the core's own when nobody declared its code.
Notice problemNotice(
  BuildContext context,
  ProblemWords? words, {
  required String message,
  NoticeKind kind = NoticeKind.problem,
  List<Widget> actions = const [],
}) {
  final said = message == '' ? null : shownText(message);
  return Notice(
    context.say(words?.text ?? Say.unknownProblem),
    kind: kind,
    detail: words == null || words.hasDetail ? said : null,
    actions: actions,
  );
}

/// The notice of an answer that is not the one hoped for.
Notice refusedNotice(BuildContext context, Refused refused) => problemNotice(
  context,
  Scope.of(context).sentences.ofAnswer(refused.code),
  message: refused.message,
);

/// One of a few, all in sight. Tab goes through them, and Enter or Space chooses.
class Choice<T> extends StatelessWidget {
  const Choice({
    required this.label,
    required this.options,
    required this.chosen,
    required this.choose,
    super.key,
  });

  final String label;
  final List<(T, String, IconData?)> options;
  final T chosen;
  final ValueChanged<T> choose;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Semantics(
      container: true,
      explicitChildNodes: true,
      label: label,
      role: SemanticsRole.radioGroup,
      child: Wrap(
        spacing: 8,
        runSpacing: 8,
        children: [
          for (final (value, text, icon) in options)
            MergeSemantics(
              child: Semantics(
                inMutuallyExclusiveGroup: true,
                checked: value == chosen,
                child: OutlinedButton(
                  onPressed: () => choose(value),
                  style: OutlinedButton.styleFrom(
                    backgroundColor: value == chosen ? palette.accent : null,
                    foregroundColor: value == chosen
                        ? palette.onAccent
                        : palette.ink,
                    side: BorderSide(
                      color: value == chosen ? palette.accent : palette.ink,
                      width: 1.5,
                    ),
                    padding: const EdgeInsets.symmetric(horizontal: 14),
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    spacing: 7,
                    children: [
                      if (icon != null) Icon(icon, size: 19),
                      Flexible(child: Text(text)),
                    ],
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

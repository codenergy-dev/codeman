import 'package:material_ui/material_ui.dart';

import 'look.dart';
import 'scope.dart';
import 'sentences.dart';
import 'symbols.dart';
import 'words.dart';

/// The Appearance screen: the colors, light or dark, the size of the text and the language.
class AppearanceScreen extends StatelessWidget {
  const AppearanceScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final Scope(:look, :setLook) = Scope.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 28,
      children: [
        Heading(context.say(Say.appearance), level: 1),
        Semantics(
          container: true,
          explicitChildNodes: true,
          label: context.say(Say.colors),
          child: LayoutBuilder(
            builder: (context, constraints) {
              final width = constraints.maxWidth;
              final columns = (width / 260).floor().clamp(1, 3);
              return Wrap(
                spacing: 16,
                runSpacing: 16,
                children: [
                  for (final theme in ColorTheme.values)
                    SizedBox(
                      width: (width - 16 * (columns - 1)) / columns - 0.01,
                      child: _ThemeCard(
                        theme,
                        isChosen: theme == look.theme,
                        choose: () => setLook(look.copyWith(theme: theme)),
                      ),
                    ),
                ],
              );
            },
          ),
        ),
        _Option(
          Say.mode,
          (label) => Choice(
            label: label,
            chosen: look.mode,
            choose: (mode) => setLook(look.copyWith(mode: mode)),
            options: [
              (
                ThemeMode.system,
                context.say(Say.followSystem),
                Symbols.contrast,
              ),
              (ThemeMode.light, context.say(Say.light), Symbols.lightMode),
              (ThemeMode.dark, context.say(Say.dark), Symbols.darkMode),
            ],
          ),
        ),
        _Option(
          Say.textSize,
          (label) => Choice(
            label: label,
            chosen: look.textPercent,
            choose: (percent) => setLook(look.copyWith(textPercent: percent)),
            options: [
              for (final percent in Look.textPercents)
                (percent, '$percent%', null),
            ],
          ),
        ),
        _Option(
          Say.language,
          (label) => Choice<Language?>(
            label: label,
            chosen: look.language,
            choose: (language) => setLook(look.withLanguage(language)),
            options: [
              (null, context.say(Say.followSystem), null),
              (Language.english, context.say(Say.english), null),
              (Language.portuguese, context.say(Say.portuguese), null),
            ],
          ),
        ),
        Prose(context.say(Say.keptHere), isSoft: true),
      ],
    );
  }
}

class _Option extends StatelessWidget {
  const _Option(this.title, this.choice);

  final Words title;
  final Widget Function(String label) choice;

  @override
  Widget build(BuildContext context) {
    final label = context.say(title);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 10,
      children: [Heading(label, level: 3), choice(label)],
    );
  }
}

/// A theme, with a small sample of its light and dark modes.
class _ThemeCard extends StatelessWidget {
  const _ThemeCard(this.theme, {required this.isChosen, required this.choose});

  final ColorTheme theme;
  final bool isChosen;
  final VoidCallback choose;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return MergeSemantics(
      child: Semantics(
        inMutuallyExclusiveGroup: true,
        checked: isChosen,
        child: OutlinedButton(
          onPressed: choose,
          style: OutlinedButton.styleFrom(
            backgroundColor: palette.card,
            side: BorderSide(
              color: isChosen ? palette.accent : palette.line,
              width: isChosen ? 3 : 1.5,
            ),
            padding: EdgeInsets.zero,
          ),
          child: Padding(
            padding: const EdgeInsets.all(3),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                ExcludeSemantics(
                  child: IntrinsicHeight(
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        for (final sample in [theme.light, theme.dark])
                          Expanded(child: _Sample(sample)),
                      ],
                    ),
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.fromLTRB(12, 10, 12, 12),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    spacing: 2,
                    children: [
                      Row(
                        children: [
                          Expanded(child: Text(context.say(theme.title))),
                          SizedBox(
                            height: 22,
                            child: isChosen
                                ? Icon(
                                    Symbols.checkCircle,
                                    fill: 1,
                                    color: palette.accent,
                                  )
                                : null,
                          ),
                        ],
                      ),
                      Text(
                        context.say(theme.about),
                        style: context.texts.bodySmall,
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _Sample extends StatelessWidget {
  const _Sample(this.palette);

  final Palette palette;

  @override
  Widget build(BuildContext context) {
    final text = context.texts.bodySmall!.copyWith(
      fontSize: 13,
      height: 1.3,
      color: palette.ink,
    );
    Widget unit(IconData icon, Words words, Color color, Color border) =>
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 5),
          decoration: BoxDecoration(
            color: palette.field,
            border: Border.all(color: border),
            borderRadius: corners,
          ),
          child: Row(
            spacing: 5,
            children: [
              Icon(icon, size: 16, fill: 1, color: color),
              Flexible(
                child: Text(
                  context.say(words),
                  style: text,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            ],
          ),
        );
    return Container(
      color: palette.background,
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 7,
        children: [
          Text(
            'Codeman',
            style: text.copyWith(fontSize: 15, fontWeight: FontWeight.w800),
            overflow: TextOverflow.ellipsis,
          ),
          FractionallySizedBox(
            alignment: Alignment.centerLeft,
            widthFactor: 0.7,
            child: Container(
              height: 7,
              decoration: BoxDecoration(
                color: palette.accent,
                borderRadius: BorderRadius.circular(2),
              ),
            ),
          ),
          unit(
            Symbols.checkCircle,
            Say.sampleGood,
            palette.accent,
            palette.line,
          ),
          unit(
            Symbols.error,
            Say.sampleProblem,
            palette.problem,
            palette.problem,
          ),
        ],
      ),
    );
  }
}

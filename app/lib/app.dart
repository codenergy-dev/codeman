import 'dart:async';

import 'package:material_ui/material_ui.dart';

import 'appearance_screen.dart';
import 'core.dart';
import 'look.dart';
import 'scope.dart';
import 'sentences.dart';
import 'symbols.dart';
import 'vault_screen.dart';
import 'words.dart';

/// The screens of this delivery, in the order of the side menu.
enum Screen {
  integrations(Say.integrations, Symbols.accountTree, isBuilt: false),
  vault(Say.vault, Symbols.encrypted),
  log(Say.log, Symbols.receipt, isBuilt: false),
  cli(Say.cli, Symbols.terminal, isBuilt: false),
  appearance(Say.appearance, Symbols.palette);

  const Screen(this.title, this.icon, {this.isBuilt = true});

  final Words title;
  final IconData icon;

  /// Only a development build lists a screen that is still to be made.
  final bool isBuilt;
}

/// The app: its look, its language, the side menu and the current screen.
class CodemanApp extends StatefulWidget {
  const CodemanApp({
    required this.core,
    required this.sentences,
    this.look = const Look(),
    super.key,
  });

  final Core core;
  final Sentences sentences;
  final Look look;

  @override
  State<CodemanApp> createState() => _CodemanAppState();
}

class _CodemanAppState extends State<CodemanApp> {
  late Look _look = widget.look;
  Screen _screen = Screen.vault;
  final _news = ValueNotifier<News?>(null);

  @override
  void dispose() {
    _news.dispose();
    super.dispose();
  }

  void _setLook(Look look) {
    setState(() => _look = look);
    unawaited(widget.core.keepLook(look.text));
  }

  @override
  Widget build(BuildContext context) {
    final language =
        _look.language ??
        (View.of(context).platformDispatcher.locale.languageCode == 'pt'
            ? Language.portuguese
            : Language.english);
    return MaterialApp(
      title: 'Codeman',
      debugShowCheckedModeBanner: false,
      locale: switch (language) {
        Language.english => const Locale('en'),
        Language.portuguese => const Locale('pt', 'BR'),
      },
      supportedLocales: const [Locale('en'), Locale('pt', 'BR')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      theme: themeOf(_look.theme.light, Brightness.light),
      darkTheme: themeOf(_look.theme.dark, Brightness.dark),
      themeMode: _look.mode,
      themeAnimationDuration: Duration.zero,
      // Over the navigator, so that the dialogs have it too.
      builder: (context, child) => Scope(
        core: widget.core,
        sentences: widget.sentences,
        language: language,
        look: _look,
        setLook: _setLook,
        child: MediaQuery(
          data: MediaQuery.of(context).copyWith(
            textScaler: TextScaler.linear(
              MediaQuery.textScalerOf(context).scale(_look.textPercent / 100),
            ),
          ),
          child: child!,
        ),
      ),
      home: _Shell(
        screen: _screen,
        go: (screen) => setState(() => _screen = screen),
        news: _news,
      ),
    );
  }
}

class _Shell extends StatelessWidget {
  const _Shell({required this.screen, required this.go, required this.news});

  final Screen screen;
  final ValueChanged<Screen> go;
  final ValueNotifier<News?> news;

  @override
  Widget build(BuildContext context) => Scaffold(
    body: Row(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _Side(screen: screen, go: go),
        Expanded(
          child: FocusTraversalGroup(
            child: SingleChildScrollView(
              key: PageStorageKey(screen),
              padding: const EdgeInsets.fromLTRB(36, 32, 36, 48),
              child: Align(
                alignment: Alignment.topLeft,
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 1100),
                  child: switch (screen) {
                    Screen.vault => VaultScreen(news: news),
                    Screen.appearance => const AppearanceScreen(),
                    _ => _NotBuilt(screen),
                  },
                ),
              ),
            ),
          ),
        ),
      ],
    ),
  );
}

class _NotBuilt extends StatelessWidget {
  const _NotBuilt(this.screen);

  final Screen screen;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    spacing: 16,
    children: [
      Heading(context.say(screen.title), level: 1),
      Prose(context.say(Say.notBuilt)),
      Prose(context.say(Say.notBuiltWhy), isSoft: true),
    ],
  );
}

class _Side extends StatelessWidget {
  const _Side({required this.screen, required this.go});

  final Screen screen;
  final ValueChanged<Screen> go;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final core = Scope.of(context).core;
    // Larger text needs a wider menu, up to where it would take the room of the screen.
    final scale = MediaQuery.textScalerOf(context).scale(1).clamp(1.0, 1.15);
    return Container(
      width: 236 * scale,
      decoration: BoxDecoration(
        color: palette.card,
        border: Border(right: BorderSide(color: palette.line)),
      ),
      child: FocusTraversalGroup(
        child: LayoutBuilder(
          builder: (context, constraints) => SingleChildScrollView(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 22),
            child: ConstrainedBox(
              constraints: BoxConstraints(
                minHeight: constraints.maxHeight - 44,
              ),
              child: IntrinsicHeight(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 12),
                      child: Text(
                        'Codeman',
                        style: context.texts.headlineMedium!.copyWith(
                          fontSize: 22,
                        ),
                      ),
                    ),
                    if (core.isDevelopment)
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 12),
                        child: Text(
                          context.say(Say.developmentBuild),
                          style: context.texts.bodySmall,
                        ),
                      ),
                    const SizedBox(height: 20),
                    Semantics(
                      container: true,
                      explicitChildNodes: true,
                      label: context.say(Say.menu),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        spacing: 2,
                        children: [
                          for (final item in Screen.values)
                            if (item.isBuilt || core.isDevelopment) ...[
                              if (item == Screen.cli)
                                const Padding(
                                  padding: EdgeInsets.symmetric(
                                    horizontal: 12,
                                    vertical: 5,
                                  ),
                                  child: Divider(height: 1),
                                ),
                              _Item(
                                item,
                                isCurrent: item == screen,
                                go: () => go(item),
                              ),
                            ],
                        ],
                      ),
                    ),
                    const Spacer(),
                    const SizedBox(height: 20),
                    Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 12),
                      child: ValueListenableBuilder(
                        valueListenable: core,
                        builder: (context, state, _) => _Foot(state),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _Item extends StatelessWidget {
  const _Item(this.screen, {required this.isCurrent, required this.go});

  final Screen screen;
  final bool isCurrent;
  final VoidCallback go;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    // Where the menu has the same color as the screen, a border tells the current item.
    final needsBorder = palette.card == palette.background;
    return MergeSemantics(
      child: Semantics(
        selected: isCurrent,
        child: TextButton(
          onPressed: go,
          style: TextButton.styleFrom(
            alignment: Alignment.centerLeft,
            backgroundColor: isCurrent ? palette.background : null,
            side: isCurrent && needsBorder
                ? BorderSide(color: palette.ink, width: 1.5)
                : null,
          ),
          child: Row(
            spacing: 12,
            children: [
              Icon(
                screen.icon,
                fill: isCurrent ? 1 : 0,
                color: isCurrent ? palette.accent : palette.ink,
              ),
              Expanded(
                child: Text(
                  context.say(screen.title),
                  style: TextStyle(
                    fontWeight: isCurrent ? FontWeight.w600 : FontWeight.w400,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// The state of the vault, in every screen: until when it is unlocked, and a button to lock it.
class _Foot extends StatefulWidget {
  const _Foot(this.state);

  final VaultState state;

  @override
  State<_Foot> createState() => _FootState();
}

class _FootState extends State<_Foot> {
  bool _isBusy = false;
  bool _failed = false;

  @override
  void didUpdateWidget(_Foot old) {
    super.didUpdateWidget(old);
    if (widget.state.status != VaultStatus.unlocked) _failed = false;
  }

  Future<void> _lock() async {
    setState(() => _isBusy = true);
    final answer = await Scope.of(context).core.ask('vault.lock');
    if (!mounted) return;
    setState(() {
      _isBusy = false;
      _failed = answer is! Done;
    });
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final VaultState(:status, :locksAt) = widget.state;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 8,
      children: [
        Semantics(
          container: true,
          liveRegion: true,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            spacing: 2,
            children: [
              switch (status) {
                VaultStatus.starting => Sign(
                  Symbols.progress,
                  context.say(Say.starting),
                  palette.soft,
                ),
                VaultStatus.missing => Sign(
                  Symbols.removeCircle,
                  context.say(Say.noVault),
                  palette.soft,
                ),
                VaultStatus.locked => Sign(
                  Symbols.lock,
                  context.say(Say.vaultLocked),
                  palette.soft,
                ),
                VaultStatus.unlocked => Sign(
                  Symbols.lockOpen,
                  context.say(Say.vaultUnlocked),
                  palette.accent,
                ),
                VaultStatus.unusable => Sign(
                  Symbols.error,
                  context.say(Say.vaultUnusable),
                  palette.problem,
                ),
                VaultStatus.failed => Sign(
                  Symbols.error,
                  context.say(Say.notWorking),
                  palette.problem,
                ),
              },
              if (status == VaultStatus.unlocked && locksAt != null)
                Padding(
                  padding: const EdgeInsets.only(left: 26),
                  child: Text(
                    context.say(Say.until.put('time', context.hourOf(locksAt))),
                    style: context.texts.bodySmall,
                  ),
                ),
            ],
          ),
        ),
        if (status == VaultStatus.unlocked) ...[
          if (_failed)
            Text(
              context.say(Say.didNotLock),
              style: context.texts.labelMedium!.copyWith(
                color: palette.problem,
              ),
            ),
          OutlinedButton(
            onPressed: _isBusy ? null : _lock,
            child: Text(context.say(Say.lock)),
          ),
        ],
      ],
    );
  }
}

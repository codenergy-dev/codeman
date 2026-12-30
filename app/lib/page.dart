import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'checkup.dart';
import 'core.dart';
import 'scope.dart';
import 'steady_focus.dart';
import 'symbols.dart';
import 'vault_sign.dart';
import 'words.dart';

/// Opens a page over the whole window, with no movement, and gives what it was left with.
///
/// It opens nothing when [context] is not of the page in sight, so that pressing a button twice
/// does not open two.
Future<T?> openPage<T>(BuildContext context, Widget page) async {
  if (!isInSight(context)) return null;
  return Navigator.of(context).push(
    PageRouteBuilder<T>(
      pageBuilder: (_, _, _) => page,
      transitionDuration: Duration.zero,
      reverseTransitionDuration: Duration.zero,
    ),
  );
}

/// Leaves the page of [context], once: another press does not take away the page before it.
void leavePage<T>(BuildContext context, [T? answer]) {
  if (isInSight(context)) Navigator.of(context).pop(answer);
}

/// Leaves every page, for the screen under them.
void leaveAllPages(BuildContext context) =>
    Navigator.of(context).popUntil((route) => route.isFirst);

/// Whether the page of [context] is the one that the person sees.
bool isInSight(BuildContext context) => ModalRoute.isCurrentOf(context) ?? true;

/// The page of every form and confirmation. Its rules are in
/// docs/operator/mac-app.md#a-page-for-one-thing.
///
/// The title, [foot] and the buttons are always in sight. [children] scroll between them.
class FlowPage extends StatefulWidget {
  const FlowPage({
    required this.title,
    required this.children,
    required this.actions,
    required this.leave,
    this.foot = const [],
    this.first,
    this.step,
    this.needs,
    this.isHeld = _never,
    super.key,
  });

  static bool _never() => false;

  final String title;
  final List<Widget> children;

  /// What is above the buttons: notices, and the only field of a page with much to read.
  final List<Widget> foot;

  /// The field of [children] to type in as the page opens. Where the text above it does not fit too,
  /// the page stays at the top, so that what will change is read first.
  final FocusNode? first;

  /// The main button, and any other. Cancel comes after them by itself.
  final List<Widget> actions;

  /// Closes the page. It gets a [GaveUp] from the person, or why the vault does not allow this any
  /// more.
  final ValueChanged<Answer> leave;

  /// Which page of the flow this is, and of how many. None for a flow of one page.
  final (int, int)? step;

  /// The state of the vault without which the page has no use.
  final VaultStatus? needs;

  /// Whether the app waits for an answer, and nothing leaves the page. It is a function because the
  /// vault may change before the page is drawn again.
  final bool Function() isHeld;

  @override
  State<FlowPage> createState() => _FlowPageState();
}

class _FlowPageState extends State<FlowPage> {
  Core? _core;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_core == null) (_core = Scope.of(context).core).addListener(_look);
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final position = PrimaryScrollController.of(context).position;
      if (position.maxScrollExtent == 0) widget.first?.requestFocus();
    });
  }

  @override
  void didUpdateWidget(FlowPage old) {
    super.didUpdateWidget(old);
    // The vault may have changed while the page waited.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _look();
    });
  }

  @override
  void dispose() {
    _core?.removeListener(_look);
    super.dispose();
  }

  void _look() {
    final now = _core!.value.status;
    final needs = widget.needs;
    if (needs == null || needs == now || widget.isHeld()) return;
    // A core that starts again may still have no vault.
    if (needs == VaultStatus.missing && now == VaultStatus.starting) return;
    widget.leave(switch ((needs, now)) {
      (VaultStatus.missing, VaultStatus.locked || VaultStatus.unlocked) =>
        const Refused('exists'),
      (_, VaultStatus.missing) => const Refused('missing'),
      // The Vault screen says it by itself.
      (VaultStatus.missing, _) || (_, VaultStatus.unlocked) => const GaveUp(),
      _ => const Refused('locked'),
    });
  }

  void _cancel() {
    if (!widget.isHeld()) widget.leave(const GaveUp());
  }

  void _back() {
    if (widget.isHeld()) return;
    widget.leave(GaveUp(isBack: (widget.step?.$1 ?? 1) > 1));
  }

  @override
  Widget build(BuildContext context) {
    final isHeld = widget.isHeld();
    final height = MediaQuery.sizeOf(context).height;
    // More room above the title in a taller window.
    final spare = ((height - 560) * 0.1).clamp(0.0, 56.0);
    const side = EdgeInsets.symmetric(horizontal: 32);
    return _Frame(
      bar: _Bar(step: widget.step, back: isHeld ? null : _back),
      leave: _cancel,
      child: Align(
        alignment: Alignment.topCenter,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 664),
          child: CustomMultiChildLayout(
            delegate: _Rows(),
            children: [
              LayoutId(
                id: _Row.title,
                child: Padding(
                  padding: side.copyWith(top: 16 + spare, bottom: 14),
                  child: Semantics(
                    namesRoute: true,
                    child: Heading(widget.title, level: 1),
                  ),
                ),
              ),
              LayoutId(
                id: _Row.content,
                child: _Turn(1, _Scrolling(widget.children)),
              ),
              LayoutId(id: _Row.foot, child: _Turn(2, _Foot(widget.foot))),
              LayoutId(
                id: _Row.actions,
                child: _Turn(
                  3,
                  Padding(
                    padding: side.copyWith(top: 18, bottom: 20),
                    child: Wrap(
                      spacing: 12,
                      runSpacing: 12,
                      children: [
                        ...widget.actions,
                        OutlinedButton(
                          onPressed: isHeld ? null : _cancel,
                          child: Text(context.say(Say.cancel)),
                        ),
                      ],
                    ),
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

/// A page to read, with nothing to confirm: the arrow at its top, and Escape, go back to the page
/// before. It is about the result of a check, and closes with all the others once that is dropped.
class ReadPage extends StatefulWidget {
  const ReadPage({required this.title, required this.children, super.key});

  final String title;
  final List<Widget> children;

  @override
  State<ReadPage> createState() => _ReadPageState();
}

class _ReadPageState extends State<ReadPage> {
  Checkup? _checkup;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_checkup == null) {
      (_checkup = Scope.of(context).checkup).addListener(_look);
    }
  }

  @override
  void dispose() {
    _checkup?.removeListener(_look);
    super.dispose();
  }

  void _look() {
    if (_checkup!.setup == null) leaveAllPages(context);
  }

  void _leave() => leavePage<void>(context);

  @override
  Widget build(BuildContext context) => SteadyFocus(
    child: _Frame(
      bar: _Bar(step: null, back: _leave),
      leave: _leave,
      child: _Scrolling([
        const SizedBox(height: 12),
        Semantics(namesRoute: true, child: Heading(widget.title, level: 1)),
        ...widget.children,
        const SizedBox(height: 32),
      ], maxWidth: 680),
    ),
  );
}

/// What every page has: the bar at its top, and the keys that leave it and that move its text.
class _Frame extends StatelessWidget {
  const _Frame({required this.bar, required this.leave, required this.child});

  final Widget bar;
  final VoidCallback leave;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    void scroll(int way) {
      final position = PrimaryScrollController.of(context).position;
      position.jumpTo(
        (position.pixels + way * 0.8 * position.viewportDimension).clamp(
          position.minScrollExtent,
          position.maxScrollExtent,
        ),
      );
    }

    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) leave();
      },
      child: CallbackShortcuts(
        bindings: {
          const SingleActivator(LogicalKeyboardKey.escape): leave,
          // A field keeps these keys to itself, and there may be nothing else to focus.
          const SingleActivator(LogicalKeyboardKey.pageUp): () => scroll(-1),
          const SingleActivator(LogicalKeyboardKey.pageDown): () => scroll(1),
        },
        // Its own scope, so that Escape works when no field or button has the focus.
        child: FocusScope(
          autofocus: true,
          child: FocusTraversalGroup(
            policy: OrderedTraversalPolicy(),
            child: Semantics(
              scopesRoute: true,
              explicitChildNodes: true,
              child: Scaffold(
                body: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _Turn(0, bar),
                    Expanded(
                      child: FocusTraversalOrder(
                        order: const NumericFocusOrder(1),
                        child: FocusTraversalGroup(
                          policy: OrderedTraversalPolicy(),
                          child: child,
                        ),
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

/// A part of the page, and when Tab gets to it. By their places alone, a field that is scrolled out
/// of sight would come after the buttons.
class _Turn extends StatelessWidget {
  const _Turn(this.number, this.child);

  final double number;
  final Widget child;

  @override
  Widget build(BuildContext context) => FocusTraversalOrder(
    order: NumericFocusOrder(number),
    child: FocusTraversalGroup(child: child),
  );
}

enum _Row { title, content, foot, actions }

/// One row after the other, from the top. When they do not fit, the title and the buttons keep
/// their height, the foot takes what it needs of the rest, and the content always keeps some.
class _Rows extends MultiChildLayoutDelegate {
  static const _leastContent = 72.0;

  @override
  void performLayout(Size size) {
    Size lay(_Row row, double height) => layoutChild(
      row,
      BoxConstraints(
        minWidth: size.width,
        maxWidth: size.width,
        maxHeight: math.max(0, height),
      ),
    );
    final title = lay(_Row.title, size.height).height;
    final actions = lay(_Row.actions, size.height - title).height;
    final free = size.height - title - actions;
    final foot = lay(_Row.foot, free - _leastContent).height;
    final content = lay(_Row.content, free - foot).height;
    positionChild(_Row.title, Offset.zero);
    positionChild(_Row.content, Offset(0, title));
    positionChild(_Row.foot, Offset(0, title + content));
    positionChild(_Row.actions, Offset(0, title + content + foot));
  }

  @override
  bool shouldRelayout(_Rows old) => false;
}

/// What stays in sight above the buttons. It scrolls only where not even that fits.
class _Foot extends StatelessWidget {
  const _Foot(this.children);

  final List<Widget> children;

  @override
  Widget build(BuildContext context) => SingleChildScrollView(
    primary: false,
    // The field is at the end.
    reverse: true,
    padding: EdgeInsets.fromLTRB(32, children.isEmpty ? 0 : 18, 32, 0),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 16,
      children: children,
    ),
  );
}

/// The arrow, the step, and until when the vault is unlocked, with a way to lock it.
class _Bar extends StatelessWidget {
  const _Bar({required this.step, required this.back});

  final (int, int)? step;
  final VoidCallback? back;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final name = context.say(Say.back);
    return Container(
      constraints: const BoxConstraints(minHeight: 60),
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 7),
      decoration: BoxDecoration(
        color: palette.card,
        border: Border(bottom: BorderSide(color: palette.line)),
      ),
      child: Row(
        spacing: 12,
        children: [
          Tooltip(
            message: name,
            excludeFromSemantics: true,
            child: TextButton(
              onPressed: back,
              style: TextButton.styleFrom(
                padding: EdgeInsets.zero,
                side: BorderSide.none,
              ),
              child: Icon(Symbols.arrowBack, semanticLabel: name),
            ),
          ),
          if (step case (final number, final all)?)
            Text(
              context.say(Say.step.put('number', '$number').put('all', '$all')),
              style: context.texts.labelMedium,
            ),
          Expanded(
            child: Align(
              alignment: Alignment.centerRight,
              child: ValueListenableBuilder(
                valueListenable: Scope.of(context).core,
                builder: (context, state, _) => VaultSign(state, isBar: true),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// What may not fit, with a bar that says so.
class _Scrolling extends StatelessWidget {
  const _Scrolling(this.children, {this.maxWidth = double.infinity});

  final List<Widget> children;
  final double maxWidth;

  @override
  Widget build(BuildContext context) => Scrollbar(
    controller: PrimaryScrollController.of(context),
    thumbVisibility: true,
    child: ScrollConfiguration(
      behavior: ScrollConfiguration.of(context).copyWith(scrollbars: false),
      child: SingleChildScrollView(
        primary: true,
        padding: const EdgeInsets.symmetric(horizontal: 32),
        child: Align(
          alignment: Alignment.topCenter,
          child: ConstrainedBox(
            constraints: BoxConstraints(maxWidth: maxWidth),
            child: SizedBox(
              width: double.infinity,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                spacing: 14,
                children: children,
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

/// A field for a password: hidden, with no suggestion and no correction, and pasting works. What
/// is typed leaves the memory only when Dart collects it, so whoever reads it clears the field at
/// once. See docs/operator/mac-app.md#where-the-password-goes.
///
/// While it [isHeld], it takes no typing. It is never disabled or read-only: when its text changes
/// at the same time, as it does here, Flutter 3.50.4 crashes on macOS with a screen reader on. See
/// docs/operator/mac-app.md#a-field-is-never-disabled.
class PasswordField extends StatelessWidget {
  const PasswordField({
    required this.label,
    required this.controller,
    this.focus,
    this.isHeld = false,
    this.autofocus = false,
    this.onChanged,
    this.onSubmitted,
    super.key,
  });

  final String label;
  final TextEditingController controller;
  final FocusNode? focus;
  final bool isHeld;
  final bool autofocus;
  final ValueChanged<String>? onChanged;
  final VoidCallback? onSubmitted;

  @override
  Widget build(BuildContext context) => LabeledField(
    label: label,
    child: Opacity(
      opacity: isHeld ? 0.5 : 1,
      child: TextField(
        controller: controller,
        focusNode: focus,
        autofocus: autofocus,
        obscureText: true,
        autocorrect: false,
        enableSuggestions: false,
        inputFormatters: [
          if (isHeld) TextInputFormatter.withFunction((before, _) => before),
        ],
        onChanged: onChanged,
        // Enter does not take the focus away, as when the password cannot be sent yet.
        onEditingComplete: () {},
        onSubmitted: (_) => isHeld ? null : onSubmitted?.call(),
      ),
    ),
  );
}

/// A field with its label above it, which a screen reader says with the field.
class LabeledField extends StatelessWidget {
  const LabeledField({required this.label, required this.child, super.key});

  final String label;
  final Widget child;

  @override
  Widget build(BuildContext context) => ConstrainedBox(
    constraints: const BoxConstraints(maxWidth: 420),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 6,
      children: [
        ExcludeSemantics(child: Text(label, style: context.texts.labelLarge)),
        Semantics(label: label, child: child),
      ],
    ),
  );
}

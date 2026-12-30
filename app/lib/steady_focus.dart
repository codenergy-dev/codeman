import 'package:material_ui/material_ui.dart';

import 'page.dart';

/// Keeps the focus where the person is. When the control that has it goes away, as a button that
/// did its work, Flutter gives it to one that had it before, such as an item of the menu. This
/// gives it to the first control of [child] that is in sight instead, and scrolls nothing.
class SteadyFocus extends StatefulWidget {
  const SteadyFocus({required this.child, super.key});

  final Widget child;

  @override
  State<SteadyFocus> createState() => _SteadyFocusState();
}

class _SteadyFocusState extends State<SteadyFocus> {
  final _area = FocusNode(canRequestFocus: false, skipTraversal: true);

  /// The control of this page that had the focus last.
  FocusNode? _last;

  @override
  void initState() {
    super.initState();
    FocusManager.instance.addListener(_look);
  }

  @override
  void dispose() {
    FocusManager.instance.removeListener(_look);
    _area.dispose();
    super.dispose();
  }

  void _look() {
    // While another page is over this one, the focus is of that page.
    if (!mounted || !isInSight(context)) return;
    final last = _last;
    if (last != null && !(last.context?.mounted ?? false)) {
      _last = null;
      _goToFirst();
      return;
    }
    final now = FocusManager.instance.primaryFocus;
    if (now != null && now is! FocusScopeNode) _last = now;
  }

  void _goToFirst() {
    final controls = _area.traversalDescendants
        .where((node) => node.context?.mounted ?? false)
        .toList();
    if (controls.isEmpty) return FocusManager.instance.primaryFocus?.unfocus();
    controls.sort((a, b) {
      final byHeight = a.rect.top.compareTo(b.rect.top);
      return byHeight != 0 ? byHeight : a.rect.left.compareTo(b.rect.left);
    });
    final seen = _area.rect;
    controls
        .firstWhere(
          (node) =>
              node.rect.top >= seen.top && node.rect.bottom <= seen.bottom,
          orElse: () => controls.first,
        )
        .requestFocus();
  }

  @override
  Widget build(BuildContext context) => Focus.withExternalFocusNode(
    focusNode: _area,
    includeSemantics: false,
    child: widget.child,
  );
}

import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart';

import 'look.dart';
import 'report.dart';
import 'scope.dart';
import 'setup.dart';
import 'unit_page.dart';
import 'unit_sign.dart';
import 'words.dart';

/// The place of all the repositories.
const _repositories = 'repositories';

/// The setup as blocks, one for each service, with a line from each unit to what it depends on.
class SetupDiagram extends StatefulWidget {
  const SetupDiagram({required this.setup, required this.lens, super.key});

  final Setup setup;
  final Lens lens;

  static const _unit = 204.0;
  static const _inside = 12.0;
  static const _gutter = 40.0;
  static const _between = 48.0;

  /// Larger text needs wider units, up to where the diagram would fit no window.
  static double _scaleOf(BuildContext context) =>
      1 + (MediaQuery.textScalerOf(context).scale(1) - 1) * 0.6;

  /// The width that it needs.
  static double widthOf(BuildContext context) =>
      3 * _unit * _scaleOf(context) + _gutter + _between + 4 * _inside;

  @override
  State<SetupDiagram> createState() => _SetupDiagramState();
}

class _SetupDiagramState extends State<SetupDiagram> {
  final _area = GlobalKey();

  /// Where each unit is. The repositories have one place for all of them.
  final Map<String, GlobalKey> _places = {};

  /// The unit with the focus or the pointer, whose lines stand out.
  String? _current;

  static String _placeOf(Unit unit) =>
      unit.part == Part.repository ? _repositories : unit.id;

  GlobalKey _keyOf(String place) => _places.putIfAbsent(place, GlobalKey.new);

  void _touch(Unit unit, {required bool isIn}) {
    final place = _placeOf(unit);
    if (isIn) {
      setState(() => _current = place);
    } else if (_current == place) {
      setState(() => _current = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final SetupDiagram(:setup, :lens) = widget;
    final width = SetupDiagram._unit * SetupDiagram._scaleOf(context);
    final github = setup.blocks
        .where((block) => block.service == Service.github)
        .firstOrNull;
    final others = [
      for (final block in setup.blocks)
        if (block != github) block,
    ];
    return Semantics(
      container: true,
      explicitChildNodes: true,
      label: context.say(Say.diagram),
      child: CustomPaint(
        key: _area,
        foregroundPainter: _Lines(
          lines: _lines(context),
          bracket: context.palette.soft,
          area: _area,
          places: _places,
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (github != null)
              FocusTraversalGroup(child: _github(context, github, width)),
            const SizedBox(width: SetupDiagram._between),
            FocusTraversalGroup(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                spacing: 18,
                children: [
                  for (final block in others)
                    _block(context, block.service.title, [
                      _column(block.units, width, gap: 26),
                    ]),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _github(BuildContext context, Block block, double width) {
    final all = block.units.where((unit) => unit.part == Part.repository);
    final repositories = [
      for (final unit in all)
        if (unit.group?.usesCodeman ?? true) unit,
    ];
    final shared = [
      for (final unit in block.units)
        if (unit.part != Part.repository &&
            unit.part != Part.reach &&
            unit.part != Part.connection)
          unit,
    ];
    // Nothing links to these.
    final apart = [
      for (final unit in all)
        if (!repositories.contains(unit)) unit,
    ];
    final reach = [
      for (final unit in block.units)
        if (unit.part == Part.reach || unit.part == Part.connection) unit,
    ];
    return _block(context, block.service.title, [
      if (all.isEmpty && shared.isEmpty)
        _column(reach, width)
      else ...[
        _together(
          Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            spacing: 26,
            children: [
              if (repositories.isNotEmpty)
                KeyedSubtree(
                  key: _keyOf(_repositories),
                  child: _column(repositories, width, gap: 8),
                ),
              if (apart.isNotEmpty) _column(apart, width, gap: 8),
              if (reach.isNotEmpty) _column(reach, width),
            ],
          ),
        ),
        const SizedBox(width: SetupDiagram._gutter),
        _together(_column(shared, width, gap: 26)),
      ],
    ]);
  }

  /// The keyboard and a screen reader go through all of [child] before what is beside it.
  Widget _together(Widget child) => Semantics(
    container: true,
    explicitChildNodes: true,
    child: FocusTraversalGroup(child: child),
  );

  Widget _block(BuildContext context, String title, List<Widget> columns) {
    final palette = context.palette;
    return Semantics(
      container: true,
      explicitChildNodes: true,
      child: Container(
        padding: const EdgeInsets.all(SetupDiagram._inside - 1),
        decoration: BoxDecoration(
          color: palette.card,
          border: Border.all(color: palette.line),
          borderRadius: corners,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          spacing: 12,
          children: [
            Heading(title, level: 3),
            Row(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: columns,
            ),
          ],
        ),
      ),
    );
  }

  Widget _column(List<Unit> units, double width, {double gap = 0}) => SizedBox(
    width: width,
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: gap,
      children: [
        for (final unit in units)
          KeyedSubtree(
            key: unit.part == Part.repository ? null : _keyOf(unit.id),
            child: _Box(
              unit,
              setup: widget.setup,
              lens: widget.lens,
              touch: (isIn) => _touch(unit, isIn: isIn),
            ),
          ),
      ],
    ),
  );

  List<_Line> _lines(BuildContext context) {
    final palette = context.palette;
    final units = widget.setup.units.toList();
    final lines = <_Line>[];
    for (final (from, to) in links) {
      final hasFrom = units.any(
        (unit) => unit.part == from && (unit.group?.usesCodeman ?? true),
      );
      if (!hasFrom) continue;
      for (final target in units.where((unit) => unit.part == to)) {
        for (final source
            in from == Part.repository
                ? const [_repositories]
                : [
                    for (final unit in units)
                      if (unit.part == from) unit.id,
                  ]) {
          final isTouched = _current == source || _current == target.id;
          final (color, thickness) = isTouched
              ? (palette.accent, 3.0)
              : switch (widget.lens) {
                  Lens.run => (palette.accent, 2.0),
                  Lens.problems when target.condition == Condition.problem => (
                    palette.problem,
                    2.0,
                  ),
                  _ => (palette.soft, 1.2),
                };
          lines.add(_Line(source, target.id, color, thickness));
        }
      }
    }
    // The thickest go over the others.
    return lines..sort((a, b) => a.thickness.compareTo(b.thickness));
  }
}

class _Box extends StatelessWidget {
  const _Box(
    this.unit, {
    required this.setup,
    required this.lens,
    required this.touch,
  });

  final Unit unit;
  final Setup setup;
  final Lens lens;
  final ValueChanged<bool> touch;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final step = lens == Lens.run ? unit.step : null;
    final stands = lens.shows(unit);
    final color = !stands
        ? palette.line
        : lens == Lens.problems
        ? palette.problem
        : palette.accent;
    final dependsOn = [
      for (final other in setup.dependsOn(unit)) context.say(other.fullName),
    ];
    return MergeSemantics(
      child: Semantics(
        hint: dependsOn.isEmpty
            ? null
            : '${context.say(Say.dependsOn)}: ${dependsOn.join(', ')}',
        child: OutlinedButton(
          onPressed: () => unawaited(openUnit(context, setup, unit)),
          onHover: touch,
          onFocusChange: touch,
          style: OutlinedButton.styleFrom(
            backgroundColor: palette.field,
            alignment: Alignment.centerLeft,
            side: BorderSide(color: color, width: stands ? 2 : 1),
            padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 9),
          ),
          child: Row(
            spacing: 9,
            children: [
              if (step != null) StepNumber(step),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  spacing: 3,
                  children: [
                    PathText(
                      context.say(unit.name),
                      style: const TextStyle(fontSize: 15, height: 1.25),
                    ),
                    UnitSign(unit),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// A line between two places, by their names.
@immutable
class _Line {
  const _Line(this.from, this.to, this.color, this.thickness);

  final String from;
  final String to;
  final Color color;
  final double thickness;

  @override
  bool operator ==(Object other) =>
      other is _Line &&
      other.from == from &&
      other.to == to &&
      other.color == color &&
      other.thickness == thickness;

  @override
  int get hashCode => Object.hash(from, to, color, thickness);
}

/// Draws each line where its places are, which is known once they are laid out.
class _Lines extends CustomPainter {
  const _Lines({
    required this.lines,
    required this.bracket,
    required this.area,
    required this.places,
  });

  final Color bracket;

  final List<_Line> lines;
  final GlobalKey area;
  final Map<String, GlobalKey> places;

  static const _corner = 8.0;
  static const _bracket = 9.0;
  static const _head = 9.0;

  @override
  void paint(Canvas canvas, Size size) {
    // The lines of the repositories come from a bracket, since they are of each one.
    final all = _rectOf(_repositories);
    if (all != null && lines.any((line) => line.from == _repositories)) {
      final right = all.right + _bracket;
      canvas.drawPath(
        Path()
          ..moveTo(right - 4, all.top + 1)
          ..lineTo(right, all.top + 1)
          ..lineTo(right, all.bottom - 1)
          ..lineTo(right - 4, all.bottom - 1),
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1.2
          ..color = bracket,
      );
    }
    for (final _Line(:from, :to, :color, :thickness) in lines) {
      final (one, other) = (_rectOf(from), _rectOf(to));
      if (one == null || other == null) continue;
      final isBelow = other.top >= one.bottom && other.left == one.left;
      final way = isBelow
          ? (Path()
              ..moveTo(one.center.dx, one.bottom)
              ..lineTo(other.center.dx, other.top - _head))
          : _across(one, other, isOne: from != _repositories);
      canvas
        ..drawPath(
          way,
          Paint()
            ..style = PaintingStyle.stroke
            ..strokeWidth = thickness
            ..color = color,
        )
        ..drawPath(
          isBelow
              ? _arrow(other.topCenter, const Offset(0, 1))
              : _arrow(other.centerLeft, const Offset(1, 0)),
          Paint()..color = color,
        );
    }
  }

  /// To the right, and up or down in the middle of the gap between the two.
  Path _across(Rect one, Rect other, {required bool isOne}) {
    final end = other.centerLeft - const Offset(_head, 0);
    final isBeside =
        one.top + _corner < end.dy && end.dy < one.bottom - _corner;
    final start = Offset(
      one.right + (isOne ? 0 : _bracket),
      isBeside ? end.dy : one.center.dy,
    );
    final path = Path()..moveTo(start.dx, start.dy);
    final height = end.dy - start.dy;
    if (height == 0) return path..lineTo(end.dx, end.dy);
    final middle = (one.right + other.left) / 2;
    final corner = math.min(_corner, height.abs() / 2);
    final down = height.sign * corner;
    return path
      ..lineTo(middle - corner, start.dy)
      ..quadraticBezierTo(middle, start.dy, middle, start.dy + down)
      ..lineTo(middle, end.dy - down)
      ..quadraticBezierTo(middle, end.dy, middle + corner, end.dy)
      ..lineTo(end.dx, end.dy);
  }

  Path _arrow(Offset tip, Offset way) {
    final back = tip - way * _head;
    final side = Offset(way.dy, way.dx) * (_head * 0.6);
    return Path()
      ..moveTo(tip.dx, tip.dy)
      ..lineTo(back.dx + side.dx, back.dy + side.dy)
      ..lineTo(back.dx - side.dx, back.dy - side.dy)
      ..close();
  }

  Rect? _rectOf(String place) {
    final box = places[place]?.currentContext?.findRenderObject();
    final whole = area.currentContext?.findRenderObject();
    if (box is! RenderBox || whole is! RenderBox || !box.attached) return null;
    return box.localToGlobal(Offset.zero, ancestor: whole) & box.size;
  }

  @override
  bool shouldRepaint(_Lines old) =>
      old.bracket != bracket || !listEquals(old.lines, lines);
}

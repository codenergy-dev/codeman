import 'package:flutter/foundation.dart';

import 'report.dart';
import 'sentences.dart';
import 'words.dart';

/// The blocks and units of the Integrations screen, made from a report. The diagram and the list
/// show the same ones. See docs/operator/mac-app.md#what-is-in-it.

/// What a unit is. Each check of `doctor` belongs to one.
enum Part {
  repository(Service.github, Say.repositories, Say.aboutRepository),
  app(Service.github, Say.codemansApp, Say.aboutApp),
  credentials(Service.github, Say.credentials, Say.aboutCredentials),
  settings(Service.github, Say.settings, Say.aboutSettings),
  pool(Service.github, Say.pool, Say.aboutPool),
  reach(Service.github, Say.reach, Say.aboutReach),
  identity(Service.google, Say.identity, Say.aboutIdentity),
  account(Service.google, Say.serviceAccount, Say.aboutServiceAccount),
  database(Service.google, Say.database, Say.aboutDatabase),
  keys(Service.google, Say.keys, Say.aboutKeys),

  /// One for each provider.
  provider(null, Say.account, Say.aboutAccount),

  /// In the place of all the units of a service that is not connected.
  connection(null, Say.connection, Say.aboutConnection);

  const Part(this.service, this.title, this.about);

  /// Null for one that several services have.
  final Service? service;
  final Words title;
  final Words about;
}

/// The unit of each check, by its whole ID or by the start of it.
const _parts = {
  'settings.organization': Part.settings,
  'settings.pool': Part.settings,
  'google.keys': Part.keys,
  'backend.provider': Part.identity,
  'backend.condition': Part.identity,
  'backend.role': Part.account,
  'backend.impersonation': Part.account,
  'backend': Part.database,
  'workflow': Part.repository,
  'settings': Part.repository,
  'app': Part.app,
  'secrets': Part.credentials,
  'variables': Part.credentials,
  'credentials': Part.credentials,
  'pool': Part.pool,
  'provider': Part.provider,
  'github': Part.reach,
};

/// The unit of a check; null for one that this app does not know.
Part? partOf(String check) => _parts[check] ?? _parts[check.split('.').first];

/// What each part depends on.
const links = [
  (Part.repository, Part.app),
  (Part.repository, Part.credentials),
  (Part.repository, Part.settings),
  (Part.settings, Part.pool),
  (Part.credentials, Part.identity),
  (Part.identity, Part.account),
  (Part.account, Part.database),
  (Part.credentials, Part.provider),
];

/// The parts in the order in which a run needs them.
const path = [
  Part.repository,
  Part.credentials,
  Part.app,
  Part.settings,
  Part.identity,
  Part.account,
  Part.database,
  Part.provider,
];

/// What to fix first: what the most depends on.
const _order = [
  Part.connection,
  Part.reach,
  Part.app,
  Part.credentials,
  Part.settings,
  Part.identity,
  Part.account,
  Part.database,
  Part.provider,
  Part.pool,
  Part.keys,
  Part.repository,
];

/// Repositories that are shown together.
enum Group {
  /// All that have a problem or a warning. Only a page shows it.
  flagged(Say.flagged, Say.aboutFlagged),
  more(Say.moreFlagged, Say.aboutFlagged),
  waiting(Say.waiting, Say.aboutWaiting),
  unsure(Say.unsure, Say.aboutUnsure),
  fine(Say.fine, Say.aboutFine),
  without(Say.without, Say.aboutWithout),
  unread(Say.unread, Say.aboutUnread);

  const Group(this.title, this.about);

  /// `{count}` is how many there are.
  final Words title;
  final Words about;

  /// Whether Codeman is in them, so that they depend on the rest.
  bool get usesCodeman => this != without && this != unread;
}

/// The same finding, in one or more places.
@immutable
class Found {
  const Found(this.finding, this.places);

  final Finding finding;

  /// The repositories or organizations that have it. Empty when there is only one possible place.
  final List<String> places;
}

/// How a unit is, in one word: the worst of its checks, or that it has none.
enum Condition { problem, warning, waiting, cannotTell, nothing, good }

/// A unit of the diagram, and a line of the list.
@immutable
class Unit {
  const Unit({
    required this.part,
    required this.service,
    required this.name,
    this.found = const [],
    this.group,
    this.repositories = const [],
  });

  final Part part;
  final Service service;
  final Words name;
  final List<Found> found;

  /// For several repositories together, whose names are in [repositories].
  final Group? group;
  final List<String> repositories;

  /// What tells it from the others.
  String get id =>
      group?.name ??
      (part == Part.repository
          ? 'repository ${name.english}'
          : '${service.name} ${part.name}');

  /// Its name out of its block.
  Words get fullName => switch (part) {
    Part.provider || Part.connection => Words(
      '${service.title}: ${name.english}',
      '${service.title}: ${name.portuguese}',
    ),
    _ => name,
  };

  Words get about => group?.about ?? part.about;

  Iterable<Found> having(Status status) =>
      found.where((one) => one.finding.status == status);

  Condition get condition {
    if (part == Part.connection || group == Group.without) {
      return Condition.nothing;
    }
    for (final (status, condition) in [
      (Status.problem, Condition.problem),
      (Status.warning, Condition.warning),
      if (group == Group.waiting) (null, Condition.waiting),
      (Status.cannotTell, Condition.cannotTell),
    ]) {
      if (status == null || having(status).isNotEmpty) return condition;
    }
    return group == Group.unread || (found.isEmpty && group == null)
        ? Condition.cannotTell
        : Condition.good;
  }

  bool get needsFix => switch (condition) {
    Condition.problem || Condition.warning => true,
    _ => false,
  };

  /// Whether something of it is a credential, of the jobs or of the operator.
  bool get holdsCredential => const {
    Part.credentials,
    Part.reach,
    Part.keys,
    Part.provider,
  }.contains(part);

  /// Its place in the path of a run, from 1.
  int? get step {
    final index = path.indexOf(part);
    return index == -1 || !(group?.usesCodeman ?? true) ? null : index + 1;
  }
}

@immutable
class Block {
  const Block(this.service, this.units);

  final Service service;
  final List<Unit> units;

  bool get isConnected => units.every((unit) => unit.part != Part.connection);
}

/// Everything that the screen shows of a report.
@immutable
class Setup {
  const Setup._({
    required this.checked,
    required this.blocks,
    required this.each,
    required this.toFix,
    required this.counts,
  });

  /// How many repositories with something to fix are shown one by one.
  static const mostShown = 3;

  factory Setup.of(Report report) => _Reader(report).setup;

  final DateTime checked;
  final List<Block> blocks;

  /// Every repository that was read, alone.
  final List<Unit> each;

  /// What to fix, the first thing first, and the unit whose page says how.
  final List<(Unit, Found)> toFix;

  /// How many different findings there are of each status.
  final Map<Status, int> counts;

  Iterable<Unit> get units => blocks.expand((block) => block.units);

  /// The services that Codeman uses, or may use, and the vault has no credential of.
  List<Service> get notConnected => [
    for (final block in blocks)
      if (!block.isConnected) block.service,
  ];

  bool get isNothingConnected => blocks.every((block) => !block.isConnected);

  List<Unit> dependsOn(Unit unit) => _linked(unit, isForward: true);
  List<Unit> neededBy(Unit unit) => _linked(unit, isForward: false);

  List<Unit> _linked(Unit unit, {required bool isForward}) {
    if (unit.step == null && unit.part != Part.pool) return const [];
    final parts = {
      for (final (from, to) in links)
        if ((isForward ? from : to) == unit.part) isForward ? to : from,
    };
    return [
      for (final other in units)
        if (parts.contains(other.part) && (other.group?.usesCodeman ?? true))
          other,
    ];
  }
}

/// Puts each finding of a report in its unit.
class _Reader {
  _Reader(this.report) {
    for (final finding in report.findings) {
      _add(finding, null);
    }
    for (final OrganizationReport(:name, :findings, :repositories)
        in report.organizations) {
      final place = _several ? name : null;
      String full(String repository) =>
          _several ? '$name/$repository' : repository;
      for (final finding in findings) {
        if (finding.check == 'github.repositories' &&
            finding.status == Status.cannotTell &&
            finding.code != 'unseen-repository') {
          _unread.addAll(finding.names('repositories').map(full));
        }
        _add(finding, place);
      }
      for (final repository in repositories) {
        _read(repository, full(repository.name));
      }
    }
  }

  final Report report;
  final Map<(Part, Service), Map<String, (Finding, List<String>)>> _found = {};
  final Map<Group, List<Unit>> _groups = {
    for (final group in Group.values) group: [],
  };
  final List<Unit> _each = [];
  final List<String> _unread = [];

  bool get _several => report.organizations.length > 1;

  void _add(Finding finding, String? place) {
    // A check that this app does not know is not lost.
    final part = partOf(finding.check) ?? Part.reach;
    final service = part.service ?? finding.service ?? Service.github;
    final (_, places) = _found
        .putIfAbsent((part, service), () => {})
        .putIfAbsent(finding.key, () => (finding, []));
    if (place != null) places.add(place);
  }

  void _read(RepositoryReport repository, String name) {
    final own = <Finding>[];
    var waits = false;
    for (final finding in repository.findings) {
      if (partOf(finding.check) == Part.repository) {
        own.add(finding);
      } else {
        waits |= finding.status == Status.problem;
        _add(finding, name);
      }
    }
    final isWithout = repository.usesCodeman == false && own.isEmpty;
    final unit = Unit(
      part: Part.repository,
      service: Service.github,
      name: Words(name, name),
      found: [for (final finding in own) Found(finding, const [])],
      group: isWithout ? Group.without : null,
    );
    if (!isWithout) _each.add(unit);
    final group = switch (unit.condition) {
      Condition.nothing => Group.without,
      Condition.problem || Condition.warning => Group.flagged,
      _ when waits => Group.waiting,
      Condition.good => Group.fine,
      _ => Group.unsure,
    };
    _groups[group]!.add(unit);
  }

  Setup get setup {
    final flagged = _groups[Group.flagged]!;
    final sorted = [
      ...flagged.where((unit) => unit.condition == Condition.problem),
      ...flagged.where((unit) => unit.condition == Condition.warning),
    ];
    // As in `_grouped`.
    final shown = sorted.length == Setup.mostShown + 1
        ? sorted.length
        : Setup.mostShown;
    final github = [
      ...sorted.take(shown),
      ?_grouped(Group.more, sorted.skip(shown)),
      for (final group in [
        Group.waiting,
        Group.unsure,
        Group.fine,
        Group.without,
      ])
        ?_grouped(group, _groups[group]!),
      if (_unread.isNotEmpty)
        Unit(
          part: Part.repository,
          service: Service.github,
          name: Group.unread.title.put('count', '${_unread.length}'),
          group: Group.unread,
          repositories: _unread,
        ),
    ];
    final blocks = [
      for (final service in Service.values)
        ?_block(service, service == Service.github ? github : const []),
    ];
    final units = [for (final block in blocks) ...block.units];
    return Setup._(
      checked: report.checked,
      blocks: blocks,
      each: _each,
      toFix: _toFix(units, sorted),
      counts: _counts(units),
    );
  }

  Unit? _grouped(Group group, Iterable<Unit> units) {
    if (units.isEmpty) return null;
    // A group of one would only hide its name.
    final isOne = units.length == 1;
    if (isOne && (group == Group.fine || group == Group.unsure)) {
      return units.single;
    }
    return Unit(
      part: Part.repository,
      service: Service.github,
      name: isOne
          ? units.single.name
          : group.title.put('count', '${units.length}'),
      group: group,
      repositories: [
        if (!isOne)
          for (final unit in units) unit.name.english,
      ],
      found: isOne ? units.single.found : _joined(units),
    );
  }

  /// The findings of several repositories, each once, with the places where it is.
  List<Found> _joined(Iterable<Unit> units) {
    final all = <String, (Finding, List<String>)>{};
    for (final unit in units) {
      for (final Found(:finding) in unit.found) {
        all
            .putIfAbsent(finding.key, () => (finding, []))
            .$2
            .add(unit.name.english);
      }
    }
    return [for (final (finding, places) in all.values) Found(finding, places)];
  }

  Block? _block(Service service, List<Unit> repositories) {
    final units = [
      ...repositories,
      for (final part in Part.values)
        if (_found[(part, service)] case final found?)
          Unit(
            part: part,
            service: service,
            name: part.title,
            found: [
              for (final (finding, places) in found.values)
                Found(finding, places),
            ],
          ),
    ];
    if (units.isEmpty) return null;
    final all = [for (final unit in units) ...unit.found];
    if (all.isEmpty ||
        !all.every((one) => one.finding.code == 'not-connected')) {
      return Block(service, units);
    }
    return Block(service, [
      Unit(
        part: Part.connection,
        service: service,
        name: Part.connection.title,
        found: all,
      ),
    ]);
  }

  List<(Unit, Found)> _toFix(List<Unit> units, List<Unit> flagged) {
    final all = <(Unit, Found)>[
      for (final part in _order)
        if (part != Part.repository)
          for (final unit in units.where((unit) => unit.part == part))
            for (final found in unit.found) (unit, found),
    ];
    final together = _grouped(Group.flagged, flagged);
    for (final found in together?.found ?? const <Found>[]) {
      final alone = units.where(
        (unit) =>
            unit.group == null &&
            found.places.length == 1 &&
            unit.part == Part.repository &&
            unit.name.english == found.places.single,
      );
      all.add((alone.firstOrNull ?? together!, found));
    }
    return [
      for (final status in [Status.problem, Status.warning])
        ...all.where((one) => one.$2.finding.status == status),
    ];
  }

  Map<Status, int> _counts(List<Unit> units) {
    final all = {for (final status in Status.values) status: <String>{}};
    for (final unit in units.where((one) => one.part != Part.connection)) {
      for (final Found(:finding) in unit.found) {
        all[finding.status]!.add(finding.key);
      }
    }
    return {
      for (final MapEntry(:key, :value) in all.entries) key: value.length,
    };
  }
}

/// What stands out in the diagram, and comes first in the list.
enum Lens {
  problems(Say.lensProblems),
  run(Say.lensRun),
  credentials(Say.lensCredentials);

  const Lens(this.title);

  final Words title;

  bool shows(Unit unit) => switch (this) {
    problems => unit.needsFix,
    run => unit.step != null,
    credentials => unit.holdsCredential,
  };

  /// The units that stand out, in their order.
  List<Unit> of(Setup setup) {
    final units = setup.units.where(shows).toList();
    if (this == credentials) return units;
    if (this == problems) {
      return [
        for (final condition in [Condition.problem, Condition.warning])
          for (final part in _order)
            ...units.where(
              (unit) => unit.condition == condition && unit.part == part,
            ),
      ];
    }
    return [
      for (var step = 1; step <= path.length; step += 1)
        ...units.where((unit) => unit.step == step),
    ];
  }
}

import 'dart:convert';

import 'package:flutter/foundation.dart';

import 'sentences.dart';

/// What a check of `doctor` answers, the worst first.
enum Status {
  problem('problem'),
  warning('warning'),
  cannotTell('cannot-tell'),
  good('good');

  const Status(this.code);

  final String code;
}

/// The services that the operator reaches, in the order in which the app shows them. The names are
/// their own, in every language.
enum Service {
  github('GitHub'),
  google('Google Cloud'),
  openrouter('OpenRouter'),
  runpod('Runpod'),
  salad('Salad');

  const Service(this.title);

  final String title;
}

/// One thing that `doctor` found: a check, a code and values, and no sentence.
@immutable
class Finding {
  const Finding(this.check, this.code, this.status, [this.values = const {}]);

  factory Finding._read(Object? value) => switch (value) {
    {
      'check': final String check,
      'code': final String code,
      'status': final String status,
    } =>
      Finding(check, code, _statusOf(status), {
        for (final MapEntry(:key, :value)
            in (value as Map<String, Object?>).entries)
          if (!const {'check', 'code', 'status'}.contains(key)) key: value,
      }),
    _ => throw const FormatException('Not a finding.'),
  };

  final String check;
  final String code;
  final Status status;
  final Map<String, Object?> values;

  Service? get service => Service.values.asNameMap()[values['service']];

  /// A command to paste in a shell, which is copied as it is.
  String? get command => _textOf('command');
  String? get source => _textOf('source');
  String? _textOf(String name) => switch (values[name]) {
    final String text => text,
    _ => null,
  };

  /// The names in a list of the values, ready to be shown.
  List<String> names(String list) => switch (values[list]) {
    final List<Object?> names => [for (final name in names) nameOf(name)],
    _ => const [],
  };

  /// Whether another is the same in every value.
  String get key => jsonEncode([check, code, status.code, values]);
}

@immutable
class RepositoryReport {
  const RepositoryReport(this.name, this.findings, {this.usesCodeman});

  final String name;

  /// Null when nobody could read whether it has a file of Codeman.
  final bool? usesCodeman;
  final List<Finding> findings;
}

@immutable
class OrganizationReport {
  const OrganizationReport(this.name, this.findings, this.repositories);

  final String name;
  final List<Finding> findings;
  final List<RepositoryReport> repositories;
}

/// The result of a check, as the core gives it. See docs/operator/mac-app.md#a-check.
@immutable
class Report {
  const Report({
    required this.checked,
    required this.findings,
    required this.organizations,
  });

  /// Throws a [FormatException] for anything that is not one.
  factory Report.read(Map<String, Object?> result) {
    if (result case {
      'checked': final String checked,
      'report': {
        'findings': final List<Object?> findings,
        'organizations': final List<Object?> organizations,
      },
    }) {
      return Report(
        checked: DateTime.parse(checked),
        findings: _findings(findings),
        organizations: [
          for (final one in organizations)
            if (one case {
              'organization': final Object name,
              'findings': final List<Object?> findings,
              'repositories': final List<Object?> repositories,
            })
              OrganizationReport(nameOf(name), _findings(findings), [
                for (final repository in repositories) _repository(repository),
              ])
            else
              throw const FormatException('Not an organization.'),
        ],
      );
    }
    throw const FormatException('Not a report.');
  }

  final DateTime checked;

  /// What is not of one organization.
  final List<Finding> findings;
  final List<OrganizationReport> organizations;
}

List<Finding> _findings(List<Object?> list) => [
  for (final one in list) Finding._read(one),
];

RepositoryReport _repository(Object? value) => switch (value) {
  {'repository': final Object name, 'findings': final List<Object?> findings} =>
    RepositoryReport(
      nameOf(name),
      _findings(findings),
      usesCodeman: switch (value['codeman']) {
        final bool uses => uses,
        _ => null,
      },
    ),
  _ => throw const FormatException('Not a repository.'),
};

/// An answer that this app does not know is never taken for a good one.
Status _statusOf(String code) => Status.values.firstWhere(
  (status) => status.code == code,
  orElse: () => Status.cannotTell,
);

const _mostCharacters = 200;

/// A name as it is shown: on one line, with codes for what nobody sees, and never longer than the
/// broker lets it be. One from a service has the broker's mark. See
/// docs/operator/results.md#untrusted-text.
String nameOf(Object? value) {
  final text = switch (value) {
    {'untrusted': final String text} => text,
    _ => '${value ?? ''}',
  };
  final runes = text.runes;
  return shownText(
    runes.length <= _mostCharacters
        ? text
        : '${String.fromCharCodes(runes.take(_mostCharacters - 1))}…',
  );
}

import 'dart:convert';

import 'package:flutter/services.dart';

import 'report.dart';
import 'sentences.dart';
import 'words.dart';

/// `src/operator/doctor/catalogue.json`, which the CLI and the core read too: the sentences of each
/// check, in each language. See docs/operator/doctor.md#operations.
class Catalogue {
  Catalogue(String json) : _data = jsonDecode(json) as Map<String, Object?>;

  static Future<Catalogue> load() async =>
      Catalogue(await rootBundle.loadString('assets/catalogue.json'));

  /// Where the pages are that say how to fix something, as `src/operator/documentation.ts` has it.
  static const documentation =
      'https://github.com/codenergy-dev/codeman/blob/main/';

  /// How many names a sentence shows before it says how many more there are.
  static const mostNames = 8;

  final Map<String, Object?> _data;

  Map<String, Object?> _part(String name) =>
      _data[name]! as Map<String, Object?>;

  Map<String, Object?>? _check(Finding finding) =>
      _part('checks')[finding.check] as Map<String, Object?>?;

  Map<String, Object?>? _code(Finding finding) {
    final codes = _check(finding)?['codes'] as Map<String, Object?>?;
    return codes?[finding.code] as Map<String, Object?>?;
  }

  /// Whether the code is a reason why any check may not tell, and not one of a check's own.
  bool isReason(Finding finding) => _code(finding) == null;

  /// What a check is about. One that this app does not know has only its ID.
  Words title(Finding finding) => switch (_check(finding)) {
    final check? => wordsOf(check['title']),
    null => Words(finding.check, finding.check),
  };

  /// What was found, with the names in their places.
  Words sentence(Finding finding) {
    final text =
        _code(finding)?['text'] ??
        _part('reasons')[finding.code] ??
        _part('reasons')['unexpected'];
    final words = wordsOf(text);
    String filled(Language language) => words
        .of(language)
        .replaceAllMapped(
          RegExp(r'\{([a-z]+)\}'),
          (match) => _value(finding, match[1]!).of(language),
        );
    return Words(filled(Language.english), filled(Language.portuguese));
  }

  /// What happens to a run when it is not good.
  Words causes(Finding finding) => wordsOf(
    _code(finding)?['causes'] ??
        _check(finding)?['causes'] ??
        _part('reasons')['unexpected'],
  );

  /// The address of the page that says how to fix it.
  String docs(Finding finding) {
    final path = _code(finding)?['docs'] ?? _check(finding)?['docs'];
    return '$documentation${path ?? 'docs/operator/doctor.md'}';
  }

  Words _value(Finding finding, String name) => switch (finding.values[name]) {
    final List<Object?> _ => listed(finding.names(name)),
    null => Say.notNamed,
    // Enough to find it. The whole one is in the file.
    final String commit when name == 'commit' && commit.length > 12 => Words(
      commit.substring(0, 12),
      commit.substring(0, 12),
    ),
    final value => Words(nameOf(value), nameOf(value)),
  };
}

/// Some names, and how many more there are.
Words listed(List<String> names, {int most = Catalogue.mostNames}) {
  final more = names.length - most;
  if (more <= 1) return Words(names.join(', '), names.join(', '));
  final first = names.take(most).join(', ');
  return Say.andMore.put('names', first).put('count', '$more');
}

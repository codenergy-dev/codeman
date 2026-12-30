import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import 'request.dart';
import 'sha256.dart';

/// The languages of the app, by the names that `sentences.json` gives them.
enum Language {
  english('en'),
  portuguese('pt-BR');

  const Language(this.code);

  final String code;
}

/// A text in each language of the app.
@immutable
class Words {
  const Words(this.english, this.portuguese);

  final String english;
  final String portuguese;

  String of(Language language) => switch (language) {
    Language.english => english,
    Language.portuguese => portuguese,
  };
}

/// What the window asked for, and keeps to compare with the request that comes back.
class Asked {
  const Asked({
    required this.vault,
    required this.operation,
    this.args = const {},
    this.made = const {},
  });

  final String vault;
  final String operation;
  final Map<String, Object> args;

  /// The arguments that the core made from a password. The window knows only their names. The core
  /// compared their values before it gave the request to the window.
  final Set<String> made;
}

/// A confirmation, as the person reads it.
class Shown {
  const Shown({required this.title, required this.rows, required this.notes});

  final String title;
  final List<(String, String)> rows;
  final List<String> notes;
}

/// Why something did not work, in the app's words, by the code that the core gives.
class ProblemWords {
  const ProblemWords(this.text, {required this.hasDetail});

  final Words text;

  /// Whether the core's own message, in English, says more than the text.
  final bool hasDetail;
}

/// `src/operator/sentences.json`, which the CLI and the core read too: the texts of confirmations,
/// and the words for the core's codes. See docs/operator/security.md#the-sentences-and-the-examples.
class Sentences {
  Sentences(String json) : _data = jsonDecode(json) as Map<String, Object?>;

  static Future<Sentences> load() async =>
      Sentences(await rootBundle.loadString('assets/sentences.json'));

  final Map<String, Object?> _data;

  Map<String, Object?> _part(String name) =>
      _data[name]! as Map<String, Object?>;

  /// One of the texts about passwords and confirmations.
  Words text(String name) => wordsOf(_part('texts')[name]);

  /// The words for the code of a vault's state; null for one that nobody declared.
  ProblemWords? ofState(String? code) => _problem('state', code);

  /// The words for the code of an answer; null for one that nobody declared.
  ProblemWords? ofAnswer(String? code) => _problem('answer', code);

  ProblemWords? _problem(String kind, String? code) {
    final all = _part('problems')[kind]! as Map<String, Object?>;
    final problem = all[code] as Map<String, Object?>?;
    if (problem == null) return null;
    return ProblemWords(
      wordsOf(problem['text']),
      hasDetail: problem['detail'] == true,
    );
  }

  /// The text of a request, or [DifferentRequest] when it is not exactly what was asked: another
  /// operation, vault or argument, or names that are not the operation's, each once and in order.
  /// Do this before asking for a password. It is `shownRequest` of `src/operator/sentences.ts`.
  Shown shown(ReadRequest request, Asked asked, Language language) {
    final sentence = _sentence(asked);
    if (request.operation != asked.operation ||
        request.vault != asked.vault ||
        request.ofClass != sentence['class']) {
      throw const DifferentRequest();
    }
    final given = {
      for (final name in asked.args.keys.followedBy(asked.made)) 'arg.$name',
    };
    final rows = <(String, String)>[];
    final left = request.rest.iterator;
    String next(String name) {
      if (!left.moveNext() || left.current.$1 != name) {
        throw const DifferentRequest();
      }
      return left.current.$2;
    }

    for (final name in (sentence['pairs']! as List<Object?>).cast<String>()) {
      final isArgument = name.startsWith('arg.');
      if (isArgument && !given.remove(name)) throw const DifferentRequest();
      final pair = _part('pairs')[name]! as Map<String, Object?>;
      final sent = isArgument ? asked.args[name.substring(4)] : null;
      final isMade = isArgument && asked.made.contains(name.substring(4));
      if (pair['kind'] == 'secret') {
        final length = next('$name.length');
        final digest = next('$name.sha256');
        final isRight = isMade
            ? RegExp(r'^[1-9][0-9]*$').hasMatch(length) &&
                  bytesOf(digest)?.length == 32
            : sent is String &&
                  length == '${sent.runes.length}' &&
                  digest == textOf(sha256(utf8.encode(sent)));
        if (!isRight) throw const DifferentRequest();
        final hidden = text('hidden').of(language);
        rows.add((
          wordsOf(pair['label']).of(language),
          hidden.replaceFirst('{length}', length),
        ));
        continue;
      }
      final value = next(name);
      if (isArgument && !isMade && value != '$sent') {
        throw const DifferentRequest();
      }
      if (pair['kind'] == 'technical') continue;
      final known = (pair['values'] as Map<String, Object?>?)?[value];
      rows.add((
        wordsOf(pair['label']).of(language),
        known == null ? shownText(value) : wordsOf(known).of(language),
      ));
    }
    if (left.moveNext() || given.isNotEmpty) throw const DifferentRequest();
    final notes = sentence['notes'] as List<Object?>? ?? const [];
    return Shown(
      title: wordsOf(sentence['title']).of(language),
      rows: rows,
      notes: [for (final note in notes) wordsOf(note).of(language)],
    );
  }

  /// The only sentence of an operation with these arguments. Without one, nobody can confirm it.
  Map<String, Object?> _sentence(Asked asked) {
    final all = _data['sentences']! as List<Object?>;
    final found = all.cast<Map<String, Object?>>().where((one) {
      final when = one['when'] as Map<String, Object?>? ?? const {};
      return one['operation'] == asked.operation &&
          when.entries.every((entry) => asked.args[entry.key] == entry.value);
    }).toList();
    if (found.length != 1) throw const DifferentRequest();
    return found.single;
  }
}

/// The text of a shared file, in each language.
Words wordsOf(Object? text) {
  final byLanguage = text! as Map<String, Object?>;
  return Words(
    byLanguage[Language.english.code]! as String,
    byLanguage[Language.portuguese.code]! as String,
  );
}

final _tricky = RegExp(
  r'[\p{Cc}\p{Default_Ignorable_Code_Point}\p{Bidi_Control}\p{Noncharacter_Code_Point}\ufff9-\ufffb\p{Cf}\p{Zl}\p{Zp}]',
  unicode: true,
);

/// A text on one line, with codes such as `\u{202e}` for what breaks a line, changes the direction
/// of text or nobody sees. Nothing in it is lost.
String shownText(String text) => text.replaceAllMapped(
  _tricky,
  (match) => '\\u{${match[0]!.runes.single.toRadixString(16)}}',
);

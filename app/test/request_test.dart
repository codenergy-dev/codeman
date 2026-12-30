import 'dart:convert';
import 'dart:io';

import 'package:codeman/request.dart';
import 'package:codeman/sentences.dart';
import 'package:codeman/sha256.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';

// The app's reader of requests, tested with the same examples as the core's.

typedef Json = Map<String, Object?>;

Uint8List _bytes(Json example) => switch (example['bytes']) {
  final String bytes => base64Url.decode(base64Url.normalize(bytes)),
  _ => utf8.encode(example['text']! as String),
};

Asked _asked(Object? asked) {
  final json = asked! as Json;
  return Asked(
    vault: json['vault']! as String,
    operation: json['operation']! as String,
    args: (json['args']! as Json).cast<String, Object>(),
  );
}

void main() {
  final sentences = Sentences(File('assets/sentences.json').readAsStringSync());
  final examples = jsonDecode(
    File('../src/operator/request-examples.json').readAsStringSync(),
  ) as Json;
  final good = (examples['good']! as List<Object?>).cast<Json>();
  final bad = (examples['bad']! as List<Object?>).cast<Json>();

  test('P-14, T-1, T-3, T-4: the shared requests are shown as they say', () {
    expect(good, isNotEmpty);
    for (final example in good) {
      for (final language in Language.values) {
        final shown = sentences.shown(
          ReadRequest.from(_bytes(example)),
          _asked(example['asked']),
          language,
        );
        final expected = (example['shown']! as Json)[language.code]! as Json;
        expect(
          {
            'title': shown.title,
            'rows': [
              for (final (label, value) in shown.rows) [label, value],
            ],
          },
          expected,
          reason: '${example['name']}',
        );
      }
    }
  });

  test('P-14, T-5: the shared requests that are wrong are refused', () {
    expect(bad, isNotEmpty);
    final asked = _asked(examples['asked']);
    for (final example in bad) {
      expect(
        () => sentences.shown(
          ReadRequest.from(_bytes(example)),
          asked,
          Language.english,
        ),
        throwsA(isA<DifferentRequest>()),
        reason: '${example['name']}',
      );
    }
  });

  test('T-2: an operation without a sentence cannot be shown', () {
    final request = ReadRequest.from(_bytes(good.first));
    expect(
      () => sentences.shown(
        request,
        Asked(vault: request.vault, operation: 'vault.lock'),
        Language.english,
      ),
      throwsA(isA<DifferentRequest>()),
    );
  });

  test('T-5: what the core made needs its form, and no other name', () {
    const made = {
      'kdf-memory',
      'kdf-passes',
      'kdf-lanes',
      'kdf-salt',
      'wrap-key',
      'proof-key',
    };
    final digest = textOf(List.filled(32, 1));
    List<List<String>> pairs() => [
      ['vault', textOf(List.filled(16, 1))],
      ['request', textOf(List.filled(32, 2))],
      ['operation', 'vault.change-password'],
      ['class', 'write'],
      ['expires', '2027-01-04T12:02:00Z'],
      ['arg.kdf-memory', '524288'],
      ['arg.kdf-passes', '3'],
      ['arg.kdf-lanes', '4'],
      ['arg.kdf-salt', 'AAAAAAAAAAAAAAAAAAAAAA'],
      ['arg.wrap-key.length', '43'],
      ['arg.wrap-key.sha256', digest],
      ['arg.proof-key.length', '43'],
      ['arg.proof-key.sha256', digest],
    ];
    Shown shown(List<List<String>> pairs, [Set<String> names = made]) =>
        sentences.shown(
          ReadRequest.from(utf8.encode(jsonEncode(pairs))),
          Asked(
            vault: textOf(List.filled(16, 1)),
            operation: 'vault.change-password',
            made: names,
          ),
          Language.english,
        );
    expect(shown(pairs()).rows, hasLength(2));
    for (final wrong in [
      pairs()..[9] = ['arg.wrap-key.length', '0'],
      pairs()..[9] = ['arg.wrap-key.length', 'many'],
      pairs()..[10] = ['arg.wrap-key.sha256', 'AAAA'],
      pairs()..removeAt(5),
      pairs()..add(['arg.planted', 'x']),
    ]) {
      expect(() => shown(wrong), throwsA(isA<DifferentRequest>()));
    }
    expect(
      () => shown(pairs(), {...made, 'planted'}),
      throwsA(isA<DifferentRequest>()),
    );
    expect(
      () => shown(pairs(), {...made}..remove('proof-key')),
      throwsA(isA<DifferentRequest>()),
    );
  });

  test('T-8: the text of an unlock says what it lets every program do', () {
    final shown = sentences.shown(
      ReadRequest.from(_bytes(good.first)),
      _asked(good.first['asked']),
      Language.portuguese,
    );
    expect(shown.title, 'Abrir o cofre');
    expect(shown.notes.first, contains('todo programa do seu usuário'));
  });

  test(
    'SHA-256 gives the digests of FIPS 180-4, at each length of a block',
    () {
      String hex(List<int> bytes) =>
          bytes.map((byte) => byte.toRadixString(16).padLeft(2, '0')).join();
      for (final (text, digest) in [
        (
          '',
          'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
        ),
        (
          'abc',
          'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
        ),
        (
          'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
          '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
        ),
        (
          'a' * 1000000,
          'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0',
        ),
      ]) {
        expect(hex(sha256(utf8.encode(text))), digest);
      }
      // Where the padding needs one more block, compared with the system's own tool.
      for (final length in [55, 56, 63, 64, 65, 119, 120]) {
        final text = 'x' * length;
        final file = File(
          '${Directory.systemTemp.createTempSync('codeman-').path}/text',
        )..writeAsStringSync(text);
        final said = Process.runSync('/usr/bin/shasum', [
          '-a',
          '256',
          file.path,
        ]).stdout;
        file.parent.deleteSync(recursive: true);
        expect('$said', startsWith(hex(sha256(utf8.encode(text)))));
      }
    },
  );
}

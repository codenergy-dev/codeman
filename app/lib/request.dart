import 'dart:convert';
import 'dart:typed_data';

/// The names that every request starts with, in this order.
const _head = ['vault', 'request', 'operation', 'class', 'expires'];

/// What is not a request, or not the one that was asked for. It never quotes what it read.
class DifferentRequest implements Exception {
  const DifferentRequest();
}

/// A request for a proof, as the app reads it from the bytes that the proof covers.
///
/// It is the reader of `src/operator/request-reader.ts`, in Dart. The examples of
/// `src/operator/request-examples.json` test both. See docs/operator/security.md#the-request.
class ReadRequest {
  const ReadRequest._({
    required this.vault,
    required this.operation,
    required this.ofClass,
    required this.rest,
  });

  /// Reads the bytes, or throws: it does not guess, skip or fill in anything.
  factory ReadRequest.from(Uint8List bytes) {
    // Dart's reader leaves out a mark of byte order, which the bytes of a request never have.
    if (bytes.length >= 3 &&
        bytes[0] == 0xef &&
        bytes[1] == 0xbb &&
        bytes[2] == 0xbf) {
      throw const DifferentRequest();
    }
    final Object? value;
    try {
      value = jsonDecode(utf8.decode(bytes));
    } on FormatException {
      throw const DifferentRequest();
    }
    if (value is! List<Object?>) throw const DifferentRequest();
    final pairs = <(String, String)>[];
    final names = <String>{};
    for (final pair in value) {
      if (pair case [final String name, final String text]
          when _isWellFormed(name) && _isWellFormed(text) && names.add(name)) {
        pairs.add((name, text));
      } else {
        throw const DifferentRequest();
      }
    }
    if (pairs.length < _head.length) throw const DifferentRequest();
    for (final (index, name) in _head.indexed) {
      if (pairs[index].$1 != name) throw const DifferentRequest();
    }
    final rest = pairs.sublist(_head.length);
    if (bytesOf(pairs[0].$2)?.length != 16 ||
        bytesOf(pairs[1].$2)?.length != 32 ||
        !rest.every((pair) => RegExp(r'^(?:arg|fact)\.').hasMatch(pair.$1))) {
      throw const DifferentRequest();
    }
    return ReadRequest._(
      vault: pairs[0].$2,
      operation: pairs[2].$2,
      ofClass: pairs[3].$2,
      rest: rest,
    );
  }

  final String vault;
  final String operation;
  final String ofClass;

  /// The arguments and the facts, with their whole names, such as `arg.service`, in order.
  final List<(String, String)> rest;
}

/// The bytes of a text in base64url; null unless it is the only way to write them, unpadded.
Uint8List? bytesOf(String text) {
  if (!RegExp(r'^[A-Za-z0-9_-]*$').hasMatch(text)) return null;
  try {
    final bytes = base64Url.decode(base64Url.normalize(text));
    return textOf(bytes) == text ? bytes : null;
  } on FormatException {
    return null;
  }
}

/// Bytes in base64url without padding, the only form that the core uses.
String textOf(List<int> bytes) => base64Url.encode(bytes).replaceAll('=', '');

/// Whether no half of a surrogate pair is alone.
bool _isWellFormed(String text) {
  for (final character in text.runes) {
    if (character >= 0xd800 && character <= 0xdfff) return false;
  }
  return true;
}

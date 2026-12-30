import 'dart:typed_data';

/// SHA-256, by FIPS 180-4, for comparing the digest of a secret argument with what was sent. The
/// app computes no key and no proof with it. Dart's own libraries have none, and the package that
/// does would be one more from pub.dev.
Uint8List sha256(List<int> message) {
  final length = message.length;
  final blocks = (length + 9 + 63) ~/ 64;
  final padded = Uint8List(blocks * 64)
    ..setAll(0, message)
    ..[length] = 0x80;
  ByteData.sublistView(padded).setUint64(padded.length - 8, length * 8);
  final state = Uint32List.fromList(_start);
  final words = Uint32List(64);
  for (var block = 0; block < blocks; block += 1) {
    final data = ByteData.sublistView(padded, block * 64, (block + 1) * 64);
    for (var i = 0; i < 16; i += 1) {
      words[i] = data.getUint32(i * 4);
    }
    for (var i = 16; i < 64; i += 1) {
      final a = words[i - 15];
      final b = words[i - 2];
      words[i] =
          words[i - 16] +
          (_turn(a, 7) ^ _turn(a, 18) ^ (a >>> 3)) +
          words[i - 7] +
          (_turn(b, 17) ^ _turn(b, 19) ^ (b >>> 10));
    }
    var [a, b, c, d, e, f, g, h] = state;
    for (var i = 0; i < 64; i += 1) {
      final first =
          h +
          (_turn(e, 6) ^ _turn(e, 11) ^ _turn(e, 25)) +
          ((e & f) ^ (~e & g)) +
          _constants[i] +
          words[i];
      final second =
          (_turn(a, 2) ^ _turn(a, 13) ^ _turn(a, 22)) +
          ((a & b) ^ (a & c) ^ (b & c));
      h = g;
      g = f;
      f = e;
      e = (d + first) & _mask;
      d = c;
      c = b;
      b = a;
      a = (first + second) & _mask;
    }
    for (final (index, value) in [a, b, c, d, e, f, g, h].indexed) {
      state[index] += value;
    }
  }
  final digest = Uint8List(32);
  final view = ByteData.sublistView(digest);
  for (final (index, value) in state.indexed) {
    view.setUint32(index * 4, value);
  }
  return digest;
}

const _mask = 0xffffffff;

int _turn(int value, int bits) =>
    (value >>> bits) | ((value << (32 - bits)) & _mask);

const _start = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, //
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];

const _constants = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, //
  0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
  0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
  0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
  0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5,
  0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

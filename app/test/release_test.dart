import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

// What the app's own files must not have.

Iterable<File> _files(String directory, String extension) =>
    Directory(directory)
        .listSync(recursive: true)
        .whereType<File>()
        .where((file) => file.path.endsWith(extension));

void main() {
  test('T-10: the app declares no link, document, service or script', () {
    final info = File('macos/Runner/Info.plist').readAsStringSync();
    for (final key in [
      'CFBundleURLTypes',
      'CFBundleDocumentTypes',
      'UTExportedTypeDeclarations',
      'UTImportedTypeDeclarations',
      'NSServices',
      'NSAppleScriptEnabled',
      'OSAScriptingDefinition',
      'NSUserActivityTypes',
    ]) {
      expect(info, isNot(contains(key)));
    }
  });

  test('no code of the app can export what its window shows', () {
    final dart = _files('lib', '.dart').toList();
    final swift = _files('macos/Runner', '.swift').toList();
    expect(dart, isNotEmpty);
    expect(swift, isNotEmpty);
    for (final file in [...dart, ...swift]) {
      final text = file.readAsStringSync();
      for (final way in [
        'toImage',
        'toByteData',
        'PictureRecorder',
        'RenderRepaintBoundary',
        'flutter_test',
        'FalseCore',
        'dart:io',
        'cacheDisplay',
        'bitmapImageRep',
        'dataWithPDF',
        'CGWindowList',
        'ScreenCaptureKit',
      ]) {
        expect(text.contains(way), isFalse, reason: '${file.path}: $way');
      }
    }
  });

  test('L-2: no code of the window writes a log', () {
    for (final file in _files('lib', '.dart')) {
      final text = file.readAsStringSync();
      for (final way in ['print(', 'dart:developer', 'reportError']) {
        expect(text.contains(way), isFalse, reason: '${file.path}: $way');
      }
    }
  });
}

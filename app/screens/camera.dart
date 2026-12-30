import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:codeman/app.dart';
import 'package:codeman/catalogue.dart';
import 'package:codeman/look.dart';
import 'package:codeman/sentences.dart';
import 'package:codeman/symbols.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import '../test/support/false_core.dart';

/// Where the images go, outside git.
final Directory _output = Directory('build/screens');

/// The fonts of the app, which a test does not load by itself: without them, text is boxes.
Future<void> loadFonts() async {
  final families = jsonDecode(
    await rootBundle.loadString('FontManifest.json'),
  ) as List<Object?>;
  for (final family in families.cast<Map<String, Object?>>()) {
    final loader = FontLoader(family['family']! as String);
    for (final font in (family['fonts']! as List<Object?>)) {
      loader.addFont(
        rootBundle.load((font! as Map<String, Object?>)['asset']! as String),
      );
    }
    await loader.load();
  }
}

/// One walk through the app, with a photograph of each step. It is a person's: it finds what is on
/// the screen by its words, and only taps, types and presses keys.
class Walk {
  Walk(
    this.tester,
    this.core, {
    required this.name,
    required this.look,
    this.size = const Size(1080, 720),
  });

  static const _pixelRatio = 1.5;
  static const _smallWidth = 460;

  final WidgetTester tester;
  final FalseCore core;

  /// The directory of its images, and the title of its sheet.
  final String name;
  final Look look;
  final Size size;
  final List<(String, ui.Image)> _taken = [];

  Language get _language => look.language!;
  String say(Words words) => words.of(_language);
  Directory get _directory => Directory('${_output.path}/$name');

  Future<void> open() async {
    tester.view.devicePixelRatio = _pixelRatio;
    tester.view.physicalSize = size * _pixelRatio;
    addTearDown(tester.view.reset);
    if (_directory.existsSync()) _directory.deleteSync(recursive: true);
    _directory.createSync(recursive: true);
    final (made, _) = await begun();
    final sentences = Sentences(
      File('assets/sentences.json').readAsStringSync(),
    );
    await tester.pumpWidget(
      CodemanApp(
        core: made,
        sentences: sentences,
        catalogue: Catalogue(File('assets/catalogue.json').readAsStringSync()),
        look: look,
      ),
    );
    await tester.pumpAndSettle();
  }

  Future<void> tell(Map<String, Object?> state) async {
    await core.tell(state);
    await tester.pumpAndSettle();
  }

  /// Presses the last thing with these words, which is a button when a title has them too.
  Future<void> tap(Words words) async {
    final found = find.text(say(words)).last;
    await tester.ensureVisible(found);
    await tester.pumpAndSettle();
    await tester.tap(found);
    await tester.pumpAndSettle();
  }

  /// Presses the arrow at the top of a page.
  Future<void> back() async {
    await tester.tap(find.widgetWithIcon(TextButton, Symbols.arrowBack));
    await tester.pumpAndSettle();
  }

  /// Types in the field that has the focus, or in the next one.
  Future<void> type(String text) async {
    while (!tester.testTextInput.hasAnyClients) {
      await tab();
    }
    tester.testTextInput.enterText(text);
    await tester.pumpAndSettle();
  }

  Future<void> press(LogicalKeyboardKey key, [int times = 1]) async {
    for (var time = 0; time < times; time += 1) {
      await tester.sendKeyEvent(key);
      await tester.pumpAndSettle();
    }
  }

  Future<void> tab([int times = 1]) => press(LogicalKeyboardKey.tab, times);
  Future<void> enter() async {
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pumpAndSettle();
  }

  /// Lets time pass, for what counts it.
  Future<void> wait(Duration time) async {
    await tester.pump(time);
    await tester.pumpAndSettle();
  }

  /// Writes what is on the screen as `NN-step.png`, and fails if some text is cut.
  Future<void> photograph(String step) async {
    _checkText(step);
    final number = '${_taken.length + 1}'.padLeft(2, '0');
    final layer = tester.binding.renderViews.first.debugLayer! as OffsetLayer;
    await tester.runAsync(() async {
      final image = await layer.toImage(Offset.zero & (size * _pixelRatio));
      await _write('$number-$step.png', image);
      _taken.add((step, await _small(image)));
      image.dispose();
    });
  }

  void _checkText(String step) {
    for (final paragraph
        in tester.allRenderObjects.whereType<RenderParagraph>()) {
      if (paragraph.overflow == TextOverflow.ellipsis) continue;
      // Flutter measures a `PathText` as one word, though it breaks after any of its signs.
      if (paragraph.text.toPlainText().contains('\u200b')) continue;
      expect(
        paragraph.didExceedMaxLines ||
            paragraph.size.width + 0.5 <
                paragraph.getMinIntrinsicWidth(double.infinity),
        isFalse,
        reason: '$name, $step: "${paragraph.text.toPlainText()}" is cut.',
      );
    }
  }

  Future<ui.Image> _small(ui.Image image) {
    final height = _smallWidth * image.height ~/ image.width;
    return _drawn(Size(_smallWidth.toDouble(), height.toDouble()), (canvas) {
      canvas.drawImageRect(
        image,
        Offset.zero & Size(image.width.toDouble(), image.height.toDouble()),
        Offset.zero & Size(_smallWidth.toDouble(), height.toDouble()),
        Paint()..filterQuality = FilterQuality.medium,
      );
    });
  }

  /// Puts all the steps of the walk in one image, to look at them together.
  Future<void> end() => tester.runAsync(() async {
    const columns = 4, gap = 12.0, label = 26.0;
    const wide = _smallWidth + gap;
    final high = _taken.first.$2.height + gap + label;
    final rows = (_taken.length / columns).ceil();
    final sheet = await _drawn(Size(wide * columns + gap, high * rows + gap), (
      canvas,
    ) {
      canvas.drawPaint(Paint()..color = const Color(0xff8a8a8a));
      for (final (index, (step, image)) in _taken.indexed) {
        final at = Offset(
          gap + wide * (index % columns),
          gap + high * (index ~/ columns),
        );
        TextPainter(
            text: TextSpan(
              text: '${index + 1}  $step',
              style: const TextStyle(
                fontFamily: 'Libre Franklin',
                fontSize: 15,
                color: Color(0xff000000),
              ),
            ),
            textDirection: TextDirection.ltr,
          )
          ..layout()
          ..paint(canvas, at);
        canvas.drawImage(image, at + const Offset(0, label), Paint());
      }
    });
    await _write('sheet.png', sheet);
    for (final (_, image) in _taken) {
      image.dispose();
    }
    sheet.dispose();
  });

  Future<void> _write(String file, ui.Image image) async {
    final data = await image.toByteData(format: ui.ImageByteFormat.png);
    File('${_directory.path}/$file')
        .writeAsBytesSync(data!.buffer.asUint8List());
  }
}

Future<ui.Image> _drawn(Size size, void Function(Canvas canvas) draw) async {
  final recorder = ui.PictureRecorder();
  draw(Canvas(recorder));
  final picture = recorder.endRecording();
  final image = await picture.toImage(size.width.ceil(), size.height.ceil());
  picture.dispose();
  return image;
}

import 'package:material_ui/material_ui.dart';

import 'app.dart';
import 'catalogue.dart';
import 'core.dart';
import 'look.dart';
import 'sentences.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final core = Core();
  final sentences = await Sentences.load();
  final catalogue = await Catalogue.load();
  final look = Look.read(await core.begin());
  runApp(
    CodemanApp(
      core: core,
      sentences: sentences,
      catalogue: catalogue,
      look: look,
    ),
  );
}

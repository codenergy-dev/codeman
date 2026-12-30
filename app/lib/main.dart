import 'package:material_ui/material_ui.dart';

import 'app.dart';
import 'core.dart';
import 'look.dart';
import 'sentences.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final core = Core();
  final sentences = await Sentences.load();
  final look = Look.read(await core.begin());
  runApp(CodemanApp(core: core, sentences: sentences, look: look));
}

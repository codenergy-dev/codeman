import 'dart:async';

import 'package:flutter/widgets.dart';

import 'core.dart';
import 'vault_window.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  final core = Core();
  unawaited(core.begin());
  runApp(VaultWindow(core: core));
}

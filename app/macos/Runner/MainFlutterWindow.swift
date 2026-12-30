import Cocoa
import FlutterMacOS

/// The app's window. What it shows is in Dart, which talks to the core through one channel.
class MainFlutterWindow: NSWindow {
  /// The smallest window that the screens are made for: see app/screens/.
  private static let smallest = NSSize(width: 760, height: 560)
  /// Where the choice of theme and language is kept, in the app's container.
  private static let look = "look"

  override func awakeFromNib() {
    let controller = FlutterViewController()
    let frame = self.frame
    contentViewController = controller
    setFrame(frame, display: true)
    contentMinSize = Self.smallest
    title = Bundle.main.object(forInfoDictionaryKey: "CFBundleName") as? String ?? "Codeman"
    RegisterGeneratedPlugins(registry: controller)
    if let core = (NSApp.delegate as? AppDelegate)?.core {
      connect(core, to: controller.engine.binaryMessenger)
    }
    super.awakeFromNib()
  }

  private func connect(_ core: Core, to messenger: FlutterBinaryMessenger) {
    let channel = FlutterMethodChannel(name: "codeman/core", binaryMessenger: messenger)
    channel.setMethodCallHandler { call, result in
      switch call.method {
      case "begin":
        result([
          "state": FlutterStandardTypedData(bytes: core.latest),
          "look": UserDefaults.standard.string(forKey: Self.look) ?? "",
          // Only such a build shows the screens that are still to be made.
          "development": Bundle.main.bundleIdentifier?.hasSuffix(".development") == true,
        ])
      case "send":
        guard let line = call.arguments as? FlutterStandardTypedData else { return result(false) }
        core.send(line.data) { sent in DispatchQueue.main.async { result(sent) } }
      case "keep-look":
        UserDefaults.standard.set(call.arguments as? String, forKey: Self.look)
        result(nil)
      default: result(FlutterMethodNotImplemented)
      }
    }
    core.received = {
      channel.invokeMethod("line", arguments: FlutterStandardTypedData(bytes: $0))
    }
  }
}

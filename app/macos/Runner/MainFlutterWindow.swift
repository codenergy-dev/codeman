import Cocoa
import FlutterMacOS

/// The app's window. What it shows is in Dart, which talks to the core through one channel.
class MainFlutterWindow: NSWindow {
  override func awakeFromNib() {
    let controller = FlutterViewController()
    let frame = self.frame
    contentViewController = controller
    setFrame(frame, display: true)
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
      case "state": result(Self.sent(core.latest))
      case "lock": core.lock { locked in DispatchQueue.main.async { result(locked) } }
      default: result(FlutterMethodNotImplemented)
      }
    }
    core.changed = { channel.invokeMethod("state", arguments: Self.sent($0)) }
  }

  private static func sent(_ state: Core.VaultState) -> [String: Any?] {
    return ["state": state.state, "problem": state.problem]
  }
}

import Cocoa
import FlutterMacOS

/// The app's life, which is the broker's too: see docs/operator/mac-app.md#the-life-of-the-broker.
@main
class AppDelegate: FlutterAppDelegate {
  /// macOS lets an app delay the sleep for up to 30 seconds.
  private static let sleepLimit = 20.0
  /// The core gives a write under way 10 seconds, and nothing may run 15 seconds after the app ends.
  private static let quitLimit = 14.0

  let core = Core()

  override func applicationWillFinishLaunching(_ notification: Notification) {
    Places.forbidCoreDumps()
    core.start()
    NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.willSleepNotification, object: nil, queue: nil
    ) { [core] _ in core.lockNow(within: Self.sleepLimit) }
    super.applicationWillFinishLaunching(notification)
  }

  /// No vault stays open without a window that shows it.
  override func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
    return true
  }

  /// The app waits for its core, and so for the broker, to be gone.
  override func applicationShouldTerminate(_ sender: NSApplication)
    -> NSApplication.TerminateReply
  {
    core.end(within: Self.quitLimit) { sender.reply(toApplicationShouldTerminate: true) }
    return .terminateLater
  }

  override func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool {
    return true
  }
}

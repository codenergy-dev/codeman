import Foundation

/// The app's child process: Codeman's core, in the app's own Node.js. It keeps the broker running
/// while the app is open, and ends with it. The window and the core exchange JSON lines, which
/// pass through here as they are. This reads only the vault's state, and the answers to what it
/// asked itself. See docs/operator/mac-app.md#the-apps-child-process.
final class Core {
  /// Called on the main queue with each line for the window, without its end.
  var received: ((Data) -> Void)?
  /// The latest state, as a line, for a window that opens later. Only for the main queue.
  private(set) var latest = Data(#"{"v":1,"state":{"state":"starting"}}"#.utf8)

  private let process = Process()
  private let input = Pipe()
  private let output = Pipe()
  /// What follows is only for this queue. The main one may be waiting for it.
  private let queue = DispatchQueue(label: "dev.codenergy.codeman.core")
  private var line = Data()
  /// The locks that this asked for. No ID of the window's starts in this way.
  private var waiting: [String: () -> Void] = [:]
  private var count = 0
  private var isRunning = false
  private var whenEnded: [() -> Void] = []
  private var isEnding = false

  func start() {
    if let problem = Places.problem(inApp: true) { return fail("unsupported", problem) }
    guard let node = Bundle.main.url(forAuxiliaryExecutable: "node"),
      let script = Bundle.main.url(forResource: "child", withExtension: "mjs", subdirectory: "core")
    else {
      return fail("no-core", "It was built without Codeman's core: use scripts/build-app.ts.")
    }
    process.executableURL = node
    process.arguments = ["--disable-sigusr1", script.path]
    process.environment = [:]
    process.currentDirectoryURL = URL(fileURLWithPath: "/")
    process.standardInput = input
    process.standardOutput = output
    process.standardError = FileHandle.nullDevice
    process.terminationHandler = { [weak self] _ in self?.queue.async { self?.ended() } }
    output.fileHandleForReading.readabilityHandler = { [weak self] handle in
      let data = handle.availableData
      if data.isEmpty { handle.readabilityHandler = nil }
      self?.queue.async { self?.read(data) }
    }
    // A child that is gone gives an error, and not a signal that ends the app.
    _ = fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
    queue.sync {
      do {
        try process.run()
        isRunning = true
      } catch {
        fail("no-core", "The app's Node.js does not start.")
      }
    }
  }

  /// Gives the core a line of the window's, which may hold a password: it is not looked at, kept
  /// or logged. `done` gets false, on any queue, when there is no core to take it.
  func send(_ line: Data, _ done: @escaping (Bool) -> Void) {
    queue.async { done(self.write(line)) }
  }

  /// Locks the vault, and blocks until it is locked or the time ends.
  func lockNow(within seconds: Double) {
    let locked = DispatchSemaphore(value: 0)
    queue.async {
      self.count += 1
      let id = "native-\(self.count)"
      self.waiting[id] = { locked.signal() }
      let message = "{\"v\":1,\"id\":\"\(id)\",\"op\":\"vault.lock\",\"args\":{}}\n"
      // Without a core there is no broker, and no open vault.
      if !self.write(Data(message.utf8)) { self.waiting.removeValue(forKey: id)?() }
    }
    _ = locked.wait(timeout: .now() + seconds)
  }

  /// Ends the core, and calls back on the main queue once it is gone, the broker included. The end
  /// of its input tells it to, as it also does when the app crashes. One that does not end in time
  /// is killed, and then its broker finds its own pipe closed.
  func end(within seconds: Double, _ done: @escaping () -> Void) {
    queue.async {
      let finish = { DispatchQueue.main.async(execute: done) }
      guard self.isRunning else { return finish() }
      self.whenEnded.append(finish)
      if self.isEnding { return }
      self.isEnding = true
      try? self.input.fileHandleForWriting.close()
      self.queue.asyncAfter(deadline: .now() + seconds) {
        if self.isRunning { kill(self.process.processIdentifier, SIGKILL) }
      }
    }
  }

  private func write(_ line: Data) -> Bool {
    guard isRunning, !isEnding else { return false }
    return (try? input.fileHandleForWriting.write(contentsOf: line)) != nil
  }

  private func read(_ data: Data) {
    line.append(data)
    while let end = line.firstIndex(of: 0x0A) {
      let one = Data(line[line.startIndex..<end])
      line = Data(line[line.index(after: end)...])
      let message = try? JSONSerialization.jsonObject(with: one) as? [String: Any]
      if let id = message?["id"] as? String, let done = waiting.removeValue(forKey: id) {
        done()
      } else {
        tell(one, isState: message?["state"] != nil)
      }
    }
  }

  private func ended() {
    isRunning = false
    // Its broker locks once it finds that the core is gone.
    for done in waiting.values { done() }
    waiting.removeAll()
    for done in whenEnded { done() }
    whenEnded.removeAll()
    if !isEnding { fail("core-ended", "Codeman's core ended.") }
  }

  /// Shows a state that the core cannot tell. The window has words for each code.
  private func fail(_ code: String, _ problem: String) {
    let message: [String: Any] = [
      "v": 1, "state": ["state": "failed", "code": code, "problem": problem],
    ]
    if let line = try? JSONSerialization.data(withJSONObject: message) {
      tell(line, isState: true)
    }
  }

  private func tell(_ line: Data, isState: Bool) {
    DispatchQueue.main.async {
      if isState { self.latest = line }
      self.received?(line)
    }
  }
}

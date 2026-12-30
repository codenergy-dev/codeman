import Foundation

/// The app's child process: Codeman's core, in the app's own Node.js. It keeps the broker running
/// while the app is open, and ends with it. The two exchange JSON lines.
/// See docs/operator/mac-app.md#the-apps-child-process.
final class Core {
  /// What the window shows of the vault, as `src/operator/app/keeper.ts` tells it.
  struct VaultState {
    let state: String
    let problem: String?
  }

  /// Called on the main queue, each time that the state changes.
  var changed: ((VaultState) -> Void)?
  /// The latest one, for a window that opens later. Only for the main queue.
  private(set) var latest = VaultState(state: "starting", problem: nil)

  private let process = Process()
  private let input = Pipe()
  private let output = Pipe()
  /// What follows is only for this queue. The main one may be waiting for it.
  private let queue = DispatchQueue(label: "dev.codenergy.codeman.core")
  private var line = Data()
  private var waiting: [String: (Bool) -> Void] = [:]
  private var count = 0
  private var isRunning = false
  private var whenEnded: [() -> Void] = []
  private var isEnding = false

  func start() {
    if let problem = Places.problem(inApp: true) { return fail(problem) }
    guard let node = Bundle.main.url(forAuxiliaryExecutable: "node"),
      let script = Bundle.main.url(forResource: "child", withExtension: "mjs", subdirectory: "core")
    else {
      return fail("This app was built without Codeman's core. Build it with scripts/build-app.ts.")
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
        fail("The app's Node.js does not start. Install the app again.")
      }
    }
  }

  /// Locks the vault. It is locked when `done` gets true, on any queue.
  func lock(_ done: @escaping (Bool) -> Void) {
    queue.async { self.ask("vault.lock", done) }
  }

  /// Locks the vault, and blocks until it is locked or the time ends.
  func lockNow(within seconds: Double) {
    let locked = DispatchSemaphore(value: 0)
    lock { _ in locked.signal() }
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

  private func ask(_ operation: String, _ done: @escaping (Bool) -> Void) {
    // Without a core there is no broker, and no open vault.
    guard isRunning, !isEnding else { return done(!isRunning) }
    count += 1
    let id = String(count)
    let message = "{\"v\":1,\"id\":\"\(id)\",\"op\":\"\(operation)\",\"args\":{}}\n"
    waiting[id] = done
    do {
      try input.fileHandleForWriting.write(contentsOf: Data(message.utf8))
    } catch {
      waiting.removeValue(forKey: id)?(false)
    }
  }

  private func read(_ data: Data) {
    line.append(data)
    while let end = line.firstIndex(of: 0x0A) {
      let message = try? JSONSerialization.jsonObject(with: line[line.startIndex..<end])
      line = Data(line[line.index(after: end)...])
      guard let message = message as? [String: Any], message["v"] as? Int == 1 else { continue }
      if let state = message["state"] as? [String: Any], let name = state["state"] as? String {
        tell(VaultState(state: name, problem: state["problem"] as? String))
      } else if let id = message["id"] as? String {
        waiting.removeValue(forKey: id)?(message["error"] == nil)
      }
    }
  }

  private func ended() {
    isRunning = false
    // Its broker locks once it finds that the core is gone.
    for done in waiting.values { done(true) }
    waiting.removeAll()
    for done in whenEnded { done() }
    whenEnded.removeAll()
    if !isEnding { fail("Codeman's core ended. Quit the app, and open it again.") }
  }

  private func fail(_ problem: String) {
    tell(VaultState(state: "failed", problem: problem))
  }

  private func tell(_ state: VaultState) {
    DispatchQueue.main.async {
      self.latest = state
      self.changed?(state)
    }
  }
}

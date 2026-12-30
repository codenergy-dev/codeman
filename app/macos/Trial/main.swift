import Foundation

/// The app without its window, for `scripts/try-app.ts` alone: a person's part comes as lines on
/// the standard input. What passes them on is the app's own `Core`, to the app's own child
/// process, in the app's sandbox. No build of the app has this file.

Places.forbidCoreDumps()
let core = Core()
core.received = { FileHandle.standardOutput.write($0 + Data([0x0A])) }
core.start()
Thread.detachNewThread {
  while let line = readLine(strippingNewline: false) {
    core.send(Data(line.utf8)) { _ in }
  }
  core.end(within: 14) { exit(0) }
}
dispatchMain()

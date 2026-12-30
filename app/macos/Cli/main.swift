import Foundation

// The entry of the app's CLI. It replaces itself with the app's Node.js, which starts only inside a
// sandbox, and runs the CLI of Codeman's core. It fixes the script, the options of Node.js and the
// environment, so whoever calls it chooses none of them. See docs/operator/mac-app.md#the-cli-of-the-app.

/// What the clone's launcher keeps too: see docs/operator/broker.md#environment.
let kept = [
  "TERM", "LANG", "LC_ALL", "LC_COLLATE", "LC_CTYPE", "LC_MESSAGES", "LC_MONETARY", "LC_NUMERIC",
  "LC_TIME", "NO_COLOR",
]

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data("Error: \(message)\n".utf8))
  exit(1)
}

/// The app's `Contents`, also when this program was reached through a link.
func contents() -> String? {
  var size: UInt32 = 0
  _NSGetExecutablePath(nil, &size)
  var path = [CChar](repeating: 0, count: Int(size))
  guard _NSGetExecutablePath(&path, &size) == 0, let real = realpath(path, nil) else { return nil }
  defer { free(real) }
  let program = URL(fileURLWithPath: String(cString: real))
  return program.deletingLastPathComponent().deletingLastPathComponent().path
}

Places.forbidCoreDumps()
if let problem = Places.problem(inApp: false) { fail(problem) }
guard let app = contents() else { fail("This program cannot find the app that it is part of.") }

let node = "\(app)/MacOS/node"
var arguments: [UnsafeMutablePointer<CChar>?] = [
  strdup(node), strdup("--disable-sigusr1"), strdup("\(app)/Resources/core/cli.mjs"),
]
// As they came, byte by byte.
for index in 1..<max(1, Int(CommandLine.argc)) {
  arguments.append(CommandLine.unsafeArgv[index])
}
arguments.append(nil)

var environment: [UnsafeMutablePointer<CChar>?] = []
for name in kept {
  guard let value = getenv(name), value.pointee != 0 else { continue }
  environment.append(strdup("\(name)=\(String(cString: value))"))
}
environment.append(nil)

execve(node, arguments, environment)
fail("The app's Node.js does not start (\(String(cString: strerror(errno)))). Install the app again.")

import Foundation

/// Where the system puts the app's containers, compared with where Codeman's core expects them.
///
/// The app and the entry of its CLI both check it before they start anything. The core computes the
/// same paths from the system's list of users, in `src/operator/app/place.ts`. See
/// docs/operator/mac-app.md#where-things-are.
enum Places {
  /// Why nothing may start; nil when every path is the expected one.
  ///
  /// The entry of the CLI has a container of its own, so it only checks the group's.
  static func problem(inApp: Bool) -> String? {
    guard let user = getpwuid(geteuid()), let directory = user.pointee.pw_dir else {
      return "The system gives this user no home directory."
    }
    let home = String(cString: directory)
    // Only a build that a team signs has a group. See docs/operator/mac-app-build.md.
    if let group = Bundle.main.object(forInfoDictionaryKey: "CodemanGroup") as? String {
      let expected = "\(home)/Library/Group Containers/\(group)"
      let given = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
      if given?.path != expected {
        return "The system does not give Codeman the place where its parts meet."
      }
    }
    let id = Bundle.main.bundleIdentifier ?? ""
    if inApp, NSHomeDirectory() != "\(home)/Library/Containers/\(id)/Data" {
      return "The system does not give Codeman the place of its vault."
    }
    return nil
  }

  /// No core dump of this process, or of one that it starts, may hold what the person types.
  static func forbidCoreDumps() {
    var none = rlimit(rlim_cur: 0, rlim_max: 0)
    setrlimit(RLIMIT_CORE, &none)
  }
}

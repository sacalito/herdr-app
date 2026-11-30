import ExpoModulesCore

// Writes the last uncaught Objective-C exception (name, reason with the module.method React Native
// adds to it, the raise-site stack) to Documents/last-crash-native.txt before the app aborts, so the
// next TestFlight crash explains itself: Settings > About > Last crash shows it.

nonisolated(unsafe) private var previousHandler: (@convention(c) (NSException) -> Void)?

public class SacherdCrashLog: ExpoAppDelegateSubscriber {
  public func subscriberDidRegister() {
    previousHandler = NSGetUncaughtExceptionHandler()
    NSSetUncaughtExceptionHandler { e in
      // RN wraps a module's exception and keeps the original (with its stack) under this key
      let raised = (e.userInfo?["RCTTurboModuleOriginalException"] as? NSException) ?? e
      var lines = [
        "native exception at \(ISO8601DateFormatter().string(from: Date()))",
        "name: \(e.name.rawValue)",
        "reason: \(e.reason ?? "-")",
      ]
      if let full = raised.userInfo?["RCTUntruncatedMessageKey"] as? String { lines.append("message: \(full)") }
      lines.append("stack:")
      lines += raised.callStackSymbols.prefix(40)
      if let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first {
        try? lines.joined(separator: "\n")
          .write(to: dir.appendingPathComponent("last-crash-native.txt"), atomically: true, encoding: .utf8)
      }
      previousHandler?(e)
    }
  }
}

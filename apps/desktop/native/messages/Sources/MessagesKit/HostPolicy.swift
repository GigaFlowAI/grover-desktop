import Foundation

// the host is fixed at build. A release
// build talks only to `app.trygrover.ai`; a dev build (compiled with `GROVER_DEV`, its own bundle
// id) only to a Grover on this Mac (`localhost`, `127.0.0.1`, `*.localhost`). The build and its
// Info.plist decide, never a link, the environment or a setting.

public enum PartBuild: Sendable, Equatable {
  case release
  case dev

  /// This binary's build. `GROVER_DEV` is passed only by the dev flavour of the desktop's mac build;
  /// every other build, the release one and `swift test` included, is `.release`.
  public static var current: PartBuild {
    #if GROVER_DEV
    return .dev
    #else
    return .release
    #endif
  }
}

public enum HostPolicy {
  /// The only host a release build talks to, whatever its Info.plist says otherwise.
  public static let groverHost = "app.trygrover.ai"

  /// The one host the part pairs with and dials, or nil (a dev build whose `GroverHost` is not on
  /// this Mac: the part then stays unpaired). A release build ignores `GroverHost` entirely.
  public static func host(for build: PartBuild, groverHost: String?) -> String? {
    switch build {
    case .release:
      return Self.groverHost
    case .dev:
      let named = groverHost?.trimmingCharacters(in: .whitespaces) ?? ""
      return !named.isEmpty && isLocalHost(named) && validHost(named) ? named : nil
    }
  }

  /// A bare hostname, optionally with a port: no path, scheme or userinfo.
  static func validHost(_ h: String) -> Bool {
    h.range(of: #"^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?$"#, options: .regularExpression) != nil
  }

  /// The Keychain service the part's tokens are kept under, its own bundle id: the dev build's
  /// never touch the release build's pairing, and neither is the retired helper's item. The dev id
  /// is the desktop's dev flavour's (`build/flavour.cjs`, `messagesBundleId`).
  public static func keychainService(_ build: PartBuild) -> String {
    build == .dev ? "ai.trygrover.desktop.dev.messages" : "ai.trygrover.desktop.messages"
  }

  /// The folder under `~/Library/Application Support` and `~/Library/Logs` the part shares with its
  /// app (Electron's support folder follows the product name): the dev build's is never the
  /// release build's (`build/flavour.cjs`'s `supportFolder`).
  public static func supportFolder(_ build: PartBuild) -> String {
    build == .dev ? "Grover (Dev)" : "Grover"
  }
}

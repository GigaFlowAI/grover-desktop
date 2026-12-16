import Foundation

// the Messages part is the texts child
// device; it sends its own manifest with the three texts capabilities it runs, and no `via`. The
// launcher builds it from its permission probe and the Pause switch, on every hello and again
// whenever either changes. It is never sent with a capability the catalog doesn't give the part.

/// Who the part is, for its manifest and its pairing.
public struct PartIdentity: Sendable, Equatable {
  /// `CFBundleShortVersionString`: the app restarts the part when this differs from its own.
  public let version: String
  public let osVersion: String
  public init(version: String, osVersion: String) { self.version = version; self.osVersion = osVersion }
}

public enum PartManifest {
  /// The catalog's texts capabilities and the one permission each needs (`capabilities.ts`).
  public static let capabilities: [(id: String, permission: PermissionKind)] = [
    ("texts.read", .fullDiskAccess),
    ("texts.send", .automationMessages),
    ("texts.watch", .fullDiskAccess),
  ]

  /// The part's manifest: each texts capability on, paused as the person set it, with the state
  /// of the permission it needs (absent from the probe: `unknown`, which counts as not granted).
  public static func build(identity: PartIdentity, permissions: [PermissionKind: PermissionState], paused: Bool) -> Manifest {
    var caps: [String: CapabilityState] = [:]
    for (id, p) in capabilities {
      caps[id] = CapabilityState(on: true, paused: paused, permissions: [p.rawValue: permissions[p] ?? .unknown])
    }
    return Manifest(platform: "macos", osVersion: identity.osVersion, appVersion: identity.version, capabilities: caps)
  }
}

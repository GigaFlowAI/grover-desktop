import Foundation

// permissions are walked one at a time, and re-checked for every manifest. The probes are
// the only code that touches macOS (the launcher's `MacPermissionProbe`); tests use a fake. Names
// come from the address book file under Full Disk Access, so there is no Contacts step.

public protocol PermissionProbe: Sendable {
  /// Checks one permission without prompting and without reading any data.
  func check(_ kind: PermissionKind) async -> PermissionState
}

public struct PermissionWalker: Sendable {
  /// The order the person is walked through them: the essential one first.
  public static let order: [PermissionKind] = [.fullDiskAccess, .automationMessages]

  let probe: PermissionProbe
  public init(probe: PermissionProbe) { self.probe = probe }

  /// Every permission's state, fresh: what the next manifest carries.
  public func snapshot() async -> [PermissionKind: PermissionState] {
    var out: [PermissionKind: PermissionState] = [:]
    for k in Self.order { out[k] = await probe.check(k) }
    return out
  }

  /// The one permission to ask for now, or nil when none is missing. Never two at once.
  public static func next(_ snapshot: [PermissionKind: PermissionState]) -> PermissionKind? {
    order.first { snapshot[$0] != .granted }
  }
}

import Darwin
import Foundation
import MessagesKit
import Security

/// the control socket's peer check. The peer's audit token (`LOCAL_PEERTOKEN`) names the
/// process that connected; its code must satisfy the browser part's designated requirement
/// (`ControlRequirement`: its bundle id and the signing team, or the dev app's pinned certificate).
/// Real-Mac only (a deferred check); tests use a fake `PeerChecker`. No requirement (a release
/// build without a team id, a dev build without its certificate hash): no peer.
struct MacPeerChecker: PeerChecker, @unchecked Sendable {
  private let requirement: SecRequirement?
  /// False when there is no requirement or it didn't parse: every peer is refused.
  var hasRequirement: Bool { requirement != nil }

  // <sys/un.h>: `SOL_LOCAL` and `LOCAL_PEERTOKEN`, spelled out in case the SDK doesn't import them.
  private static let solLocal: Int32 = 0
  private static let localPeerToken: Int32 = 0x006

  init(requirementText: String?) {
    var req: SecRequirement?
    if let text = requirementText, SecRequirementCreateWithString(text as CFString, [], &req) == errSecSuccess {
      requirement = req
    } else {
      requirement = nil
    }
  }

  func allows(fd: Int32) -> Bool {
    guard let requirement else { return false }
    var token = audit_token_t()
    var len = socklen_t(MemoryLayout<audit_token_t>.size)
    guard getsockopt(fd, Self.solLocal, Self.localPeerToken, &token, &len) == 0 else { return false }
    let data = withUnsafeBytes(of: &token) { Data($0) }
    let attrs = [kSecGuestAttributeAudit: data] as CFDictionary
    var code: SecCode?
    guard SecCodeCopyGuestWithAttributes(nil, attrs, [], &code) == errSecSuccess, let code else { return false }
    return SecCodeCheckValidity(code, [], requirement) == errSecSuccess
  }
}

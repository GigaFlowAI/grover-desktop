import ApplicationServices
import Foundation
import MessagesKit

/// checks each permission without prompting and without reading any message or contact.
/// Real-Mac only (deferred check): the unit tests use a fake `PermissionProbe`.
struct MacPermissionProbe: PermissionProbe {
  func check(_ kind: PermissionKind) async -> PermissionState {
    switch kind {
    case .fullDiskAccess: return fullDiskAccess()
    case .automationMessages: return automation(prompt: false)
    }
  }

  /// Full Disk Access is held if a protected file can be opened for reading. The TCC database is
  /// the standard probe: it needs the grant, and is not Messages data (nothing is read from it).
  private func fullDiskAccess() -> PermissionState {
    let path = NSHomeDirectory() + "/Library/Application Support/com.apple.TCC/TCC.db"
    let fd = open(path, O_RDONLY)
    if fd >= 0 { close(fd); return .granted }
    return errno == EPERM || errno == EACCES ? .missing : .unknown
  }

  /// Automation of Messages, asked of the system; with `prompt` macOS shows its prompt when it has
  /// never been answered. macOS attributes this request to the main app, so the
  /// prompt names Grover, the main app, and needs the main app's usage string.
  func automation(prompt: Bool, failed: (Int) -> Void = { _ in }) -> PermissionState {
    var target = AEAddressDesc()
    let bundle = "com.apple.MobileSMS"
    let made = AECreateDesc(DescType(typeApplicationBundleID), bundle, bundle.utf8.count, &target)
    guard made == noErr else {
      failed(abs(Int(made)))
      return .unknown
    }
    defer { AEDisposeDesc(&target) }
    let status = AEDeterminePermissionToAutomateTarget(
      &target, AEEventClass(typeWildCard), AEEventID(typeWildCard), prompt)
    if status != noErr { failed(abs(Int(status))) }
    switch status {
    case noErr: return .granted
    case OSStatus(errAEEventNotPermitted): return .missing
    default: return .unknown  // not asked yet, or Messages not running
    }
  }
}

/// `check_automation`: asks with the prompt allowed, so a first send never waits on it.
struct MacAutomationCheck: AutomationCheck {
  let log: PartLog

  func ask() async {
    _ = MacPermissionProbe().automation(prompt: true) { log.log(.automationRefused, $0) }
  }
}

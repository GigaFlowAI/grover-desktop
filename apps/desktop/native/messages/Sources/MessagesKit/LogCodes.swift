import Foundation

// the part's logs hold codes only. The one way to log is a `LogCode`
// (a fixed event name) and an optional integer; there is no function that takes a string, so a
// pairing code, a token, a verifier, a chat, a name or a message can't be logged by accident.

public enum LogCode: String, CaseIterable, Sendable {
  case started
  case pairBegun = "pair_begun"
  case pairPreviewed = "pair_previewed"
  case pairDeclined = "pair_declined"
  case pairRedeemed = "pair_redeemed"
  case pairRefused = "pair_refused"
  case tokenRefreshed = "token_refreshed"
  case tokenRefused = "token_refused"
  case socketConnecting = "socket_connecting"
  case socketHello = "socket_hello"
  case socketClosed = "socket_closed"
  case socketBackoff = "socket_backoff"
  case manifestSent = "manifest_sent"
  case callReceived = "call_received"
  case callAnswered = "call_answered"
  case callRefusedPaused = "call_refused_paused"
  /// the core refused a call its manifest doesn't allow; a fresh manifest follows.
  case callRefusedManifest = "call_refused_manifest"
  case pausedOn = "paused_on"
  case pausedOff = "paused_off"
  case permissionChecked = "permission_checked"
  /// asking macOS for Automation of Messages didn't end in a yes. The detail is macOS's
  /// status without its minus sign: 1743 said no, 1744 not asked yet, 600 Messages not running.
  case automationRefused = "automation_refused"
  case forgotten
  case restartAsked = "restart_asked"
  case controlListening = "control_listening"
  case controlUnavailable = "control_unavailable"
  case controlAccepted = "control_accepted"
  /// a peer whose code signature isn't the browser part's; closed unanswered.
  case controlPeerRefused = "control_peer_refused"
  /// the part has no requirement to check a peer against (a release without its
  /// team id, a dev part without the dev app's certificate hash): it answers no one.
  case controlNoRequirement = "control_no_requirement"
  /// The detail is the command's index in `ControlCommand.allCases`.
  case controlCommand = "control_command"
  case controlBadRequest = "control_bad_request"
  case coreStarted = "core_started"
  case coreRestarted = "core_restarted"
  case coreUnavailable = "core_unavailable"
  /// The detail is how many seconds the call took.
  case coreTimedOut = "core_timed_out"
  case coreDied = "core_died"
  case chatExcluded = "chat_excluded"
  case chatIncluded = "chat_included"
}

public protocol LogSink: Sendable {
  func write(_ line: String)
}

public struct PartLog: Sendable {
  private let sink: LogSink
  public init(sink: LogSink) { self.sink = sink }

  /// `code` or `code detail`, detail being a count or a status number (never text).
  public func log(_ code: LogCode, _ detail: Int? = nil) {
    sink.write(detail.map { "\(code.rawValue) \($0)" } ?? code.rawValue)
  }
}

/// Appends to `~/Library/Logs/Grover/messages.log`, trimmed to its last 128 KB past 256 KB.
public final class FileLogSink: LogSink, @unchecked Sendable {
  private let url: URL
  private let lock = NSLock()
  public init(url: URL) {
    self.url = url
    try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    if let d = try? Data(contentsOf: url), d.count > 256 * 1024 {
      try? d.suffix(128 * 1024).write(to: url)
    }
  }
  public func write(_ line: String) {
    lock.lock(); defer { lock.unlock() }
    let stamped = "\(ISO8601DateFormatter().string(from: Date())) \(line)\n"
    if let h = try? FileHandle(forWritingTo: url) {
      defer { try? h.close() }
      _ = try? h.seekToEnd()
      try? h.write(contentsOf: Data(stamped.utf8))
    } else {
      try? Data(stamped.utf8).write(to: url)
    }
  }
}

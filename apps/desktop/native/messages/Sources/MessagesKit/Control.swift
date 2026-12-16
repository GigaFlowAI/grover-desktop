import Foundation

// the control socket, `messages-control@1`
// (`control.ts` in `@grover/device-protocol`). The part listens on
// `~/Library/Application Support/Grover/messages/control.sock` (folder 0700, socket 0600) and, for
// each connection, checks the peer's code signature first: only the browser part of this same app
// (its bundle id and the signing team) is answered; anyone else is closed unanswered and logged
// `control_peer_refused`. One JSON object per line each way. No command reads a message, a chat or
// a name, no answer carries a token or the verifier: the status is state, versions and the two
// permissions. The chat list for "Chats Grover never reads" is shown in the part's own window.

public enum ControlCommand: String, CaseIterable, Sendable {
  case status
  case pairBegin = "pair_begin"
  case pair
  case pause
  case resume
  case showExclusions = "show_exclusions"
  case checkAutomation = "check_automation"
  case forget
  case restart
}

public enum ControlError: String, Error, Sendable {
  case badRequest = "bad_request"
  case pairNotBegun = "pair_not_begun"
  case pairDeclined = "pair_declined"
  case pairRefused = "pair_refused"
  case network
  case notPaired = "not_paired"
}

public let controlVersion = 1
public let controlLineMax = 4096
/// Under the person's home folder: `CONTROL_SOCKET_PATH` for the release build; the dev build's is
/// under its own support folder.
public func controlSocketPath(_ build: PartBuild) -> String {
  "Library/Application Support/\(HostPolicy.supportFolder(build))/messages/control.sock"
}

public struct ControlRequest: Equatable, Sendable {
  public let id: Int
  public let command: ControlCommand
  public let code: String?

  /// Strict: `{ v: 1, id, cmd }` plus `code` for `pair` only; anything else is a bad request.
  /// Returns the id when one is readable, so a bad request can still be answered.
  public static func parse(_ line: String) -> (request: ControlRequest?, id: Int?) {
    guard line.utf8.count <= controlLineMax,
      let v = try? JSONDecoder().decode(JSONValue.self, from: Data(line.utf8)), case .object(let o) = v
    else { return (nil, nil) }
    var id: Int?
    if case .number(let n)? = o["id"], n >= 0, n <= 2_147_483_648, n == n.rounded() { id = Int(n) }
    guard let id, o["v"] == .number(Double(controlVersion)), case .string(let c)? = o["cmd"],
      let cmd = ControlCommand(rawValue: c)
    else { return (nil, id) }
    let allowed: Set<String> = cmd == .pair ? ["v", "id", "cmd", "code"] : ["v", "id", "cmd"]
    guard Set(o.keys).isSubset(of: allowed) else { return (nil, id) }
    var code: String?
    if cmd == .pair {
      guard case .string(let raw)? = o["code"], let normal = PairingCode.normalize(raw) else { return (nil, id) }
      code = normal
    }
    return (ControlRequest(id: id, command: cmd, code: code), id)
  }
}

/// the status. State, versions and the two permissions only.
public struct PartStatus: Equatable, Sendable {
  public let version: String
  public let state: ConnectionStatus
  public let paused: Bool
  public let permissions: [PermissionKind: PermissionState]
  public init(version: String, state: ConnectionStatus, paused: Bool, permissions: [PermissionKind: PermissionState]) {
    self.version = version; self.state = state; self.paused = paused; self.permissions = permissions
  }

  var json: JSONValue {
    .object([
      "version": .string(version),
      "protocol": .string(deviceProtocol),
      "state": .string(state.rawValue),
      "paused": .bool(paused),
      "permissions": .object([
        "full_disk_access": .string((permissions[.fullDiskAccess] ?? .unknown).rawValue),
        "automation_messages": .string((permissions[.automationMessages] ?? .unknown).rawValue),
      ]),
    ])
  }
}

public enum ControlAnswer: Equatable, Sendable {
  case ok(id: Int, status: PartStatus?, challenge: String?)
  case refused(id: Int, error: ControlError)

  public var line: String {
    var o: [String: JSONValue] = ["v": .number(Double(controlVersion))]
    switch self {
    case .ok(let id, let status, let challenge):
      o["id"] = .number(Double(id)); o["ok"] = .bool(true)
      if let status { o["status"] = status.json }
      if let challenge { o["challenge"] = .string(challenge) }
    case .refused(let id, let error):
      o["id"] = .number(Double(id)); o["ok"] = .bool(false); o["error"] = .string(error.rawValue)
    }
    let enc = JSONEncoder()
    enc.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return String(decoding: (try? enc.encode(JSONValue.object(o))) ?? Data(), as: UTF8.self)
  }
}

/// What the commands do. `PartController` is the real one; tests use fakes.
public protocol PartActions: Sendable {
  func status() async -> PartStatus
  func pairBegin() async -> String
  /// nil when paired; else why not.
  func pair(code: String) async -> ControlError?
  func setPaused(_ on: Bool) async
  func showExclusions() async
  func checkAutomation() async
  func forget() async
  func restart() async
}

public struct ControlDispatcher: Sendable {
  let actions: PartActions
  let log: PartLog
  public init(actions: PartActions, log: PartLog) { self.actions = actions; self.log = log }

  /// The answer line for one request line, or nil to close the connection (no readable id).
  public func answer(_ line: String) async -> String? {
    let (parsed, id) = ControlRequest.parse(line)
    guard let r = parsed else {
      log.log(.controlBadRequest)
      return id.map { ControlAnswer.refused(id: $0, error: .badRequest).line }
    }
    log.log(.controlCommand, ControlCommand.allCases.firstIndex(of: r.command))
    switch r.command {
    case .status:
      return ControlAnswer.ok(id: r.id, status: await actions.status(), challenge: nil).line
    case .pairBegin:
      return ControlAnswer.ok(id: r.id, status: nil, challenge: await actions.pairBegin()).line
    case .pair:
      if let e = await actions.pair(code: r.code ?? "") { return ControlAnswer.refused(id: r.id, error: e).line }
    case .pause: await actions.setPaused(true)
    case .resume: await actions.setPaused(false)
    case .showExclusions: await actions.showExclusions()
    case .checkAutomation: await actions.checkAutomation()
    case .forget: await actions.forget()
    case .restart:
      // Answered first; the part exits after (launchd starts it again).
      let line = ControlAnswer.ok(id: r.id, status: await actions.status(), challenge: nil).line
      Task { try? await Task.sleep(nanoseconds: 200_000_000); await actions.restart() }
      return line
    }
    return ControlAnswer.ok(id: r.id, status: await actions.status(), challenge: nil).line
  }
}

/// whether a connected peer is the browser part (its code signature, from its audit token).
public protocol PeerChecker: Sendable {
  func allows(fd: Int32) -> Bool
}

/// the designated requirement a peer must satisfy: the browser part's bundle id and its
/// signer. A release build signed by Apple: Apple's anchor and the signing team. A release build
/// with no team (the command-line install without an Apple Developer account): the one
/// certificate the installer signed this Mac's copy with, pinned by its SHA-1 (`GroverCertHash`,
/// written into the part's Info.plist by the installer before it signs the part); a team, when
/// there is one, always wins. A dev build: the one certificate the dev app is signed
/// with, the local "Grover Dev" identity (`GroverDevCertHash`, written by build/messages-part.cjs).
/// An identifier alone is a claim any same-user process can make, so without a team or a pinned
/// certificate the part answers no one: it fails closed.
public enum ControlRequirement {
  public static let releaseApp = "ai.trygrover.desktop"
  public static let devApp = "ai.trygrover.desktop.dev"

  public static func string(build: PartBuild, teamID: String?, devCertHash: String? = nil,
                            localCertHash: String? = nil) -> String? {
    switch build {
    case .release:
      let team = teamID?.trimmingCharacters(in: .whitespaces) ?? ""
      if team.range(of: #"^[A-Z0-9]{10}$"#, options: .regularExpression) != nil {
        return #"anchor apple generic and identifier "\#(releaseApp)" and certificate leaf[subject.OU] = "\#(team)""#
      }
      // no Apple team: this Mac's own certificate, the one the installer signed with.
      guard let hash = pinnedHash(localCertHash) else { return nil }
      return #"identifier "\#(releaseApp)" and certificate leaf = H"\#(hash)""#
    case .dev:
      // A self-signed certificate has no Apple anchor or team: its own hash is the pin.
      guard let hash = pinnedHash(devCertHash) else { return nil }
      return #"identifier "\#(devApp)" and certificate leaf = H"\#(hash)""#
    }
  }

  /// A certificate's SHA-1 as 40 hex digits (upper case), or nil for anything else.
  static func pinnedHash(_ raw: String?) -> String? {
    let hash = raw?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    guard hash.count == 40, hash.allSatisfy(\.isHexDigit) else { return nil }
    return hash.uppercased()
  }
}

/// The listening socket. One thread accepts; each accepted peer is checked before a byte is read,
/// then served on its own thread, one line in, one line out.
public final class ControlServer: @unchecked Sendable {
  private let path: String
  private let checker: PeerChecker
  private let log: PartLog
  private let dispatcher: ControlDispatcher
  private let lock = NSLock()
  private var listenFD: Int32 = -1
  private var clients: Set<Int32> = []

  public init(path: String, checker: PeerChecker, dispatcher: ControlDispatcher, log: PartLog) {
    self.path = path; self.checker = checker; self.dispatcher = dispatcher; self.log = log
  }

  public enum Failure: Error { case socket(Int32) }

  /// Makes the folder (0700), replaces a stale socket, listens (0600), and accepts on a thread.
  public func start() throws {
    let dir = (path as NSString).deletingLastPathComponent
    try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true,
                                            attributes: [.posixPermissions: 0o700])
    chmod(dir, 0o700)
    unlink(path)
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { throw Failure.socket(errno) }
    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    let bytes = Array(path.utf8)
    guard bytes.count < MemoryLayout.size(ofValue: addr.sun_path) else { close(fd); throw Failure.socket(ENAMETOOLONG) }
    withUnsafeMutableBytes(of: &addr.sun_path) { raw in
      for (i, b) in bytes.enumerated() { raw[i] = b }
      raw[bytes.count] = 0
    }
    let size = socklen_t(MemoryLayout<sockaddr_un>.size)
    let bound = withUnsafePointer(to: &addr) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, size) }
    }
    guard bound == 0, chmod(path, 0o600) == 0, listen(fd, 8) == 0 else {
      let e = errno
      close(fd)
      throw Failure.socket(e)
    }
    lock.withLock { listenFD = fd }
    log.log(.controlListening)
    let t = Thread { [weak self] in self?.acceptLoop(fd) }
    t.start()
  }

  public func stop() {
    let (fd, open) = lock.withLock { () -> (Int32, Set<Int32>) in
      let r = (listenFD, clients)
      listenFD = -1
      clients = []
      return r
    }
    if fd >= 0 { shutdown(fd, SHUT_RDWR); close(fd) }
    for c in open { shutdown(c, SHUT_RDWR) }
    unlink(path)
  }

  private func acceptLoop(_ fd: Int32) {
    while true {
      let c = accept(fd, nil, nil)
      if c < 0 {
        if errno == EINTR { continue }
        return  // closed by stop()
      }
      var on: Int32 = 1
      setsockopt(c, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
      guard checker.allows(fd: c) else {
        log.log(.controlPeerRefused)
        close(c)
        continue
      }
      log.log(.controlAccepted)
      lock.withLock { _ = clients.insert(c) }
      let t = Thread { [weak self] in self?.serve(c) }
      t.start()
    }
  }

  private func serve(_ c: Int32) {
    defer {
      lock.withLock { _ = clients.remove(c) }
      close(c)
    }
    var pending = [UInt8]()
    var buf = [UInt8](repeating: 0, count: 1024)
    while true {
      let n = read(c, &buf, buf.count)
      if n <= 0 { return }
      pending.append(contentsOf: buf[0..<n])
      while let nl = pending.firstIndex(of: 0x0A) {
        let line = String(decoding: pending[..<nl], as: UTF8.self)
        pending.removeSubrange(...nl)
        guard let answer = run(line) else { return }
        let out = Array((answer + "\n").utf8)
        var sent = 0
        while sent < out.count {
          let w = out[sent...].withUnsafeBytes { write(c, $0.baseAddress, $0.count) }
          if w <= 0 { return }
          sent += w
        }
      }
      if pending.count > controlLineMax { return }  // a line too long: close
    }
  }

  /// Runs the async dispatcher from this connection's thread.
  private func run(_ line: String) -> String? {
    let box = AnswerBox()
    let done = DispatchSemaphore(value: 0)
    Task { [dispatcher] in
      box.value = await dispatcher.answer(line)
      done.signal()
    }
    done.wait()
    return box.value
  }
}

private final class AnswerBox: @unchecked Sendable { var value: String? }

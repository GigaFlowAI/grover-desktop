import Foundation

// the TypeScript core (`packages/local-imessage`, bundled as `core.js`) runs as a child
// process of the launcher on the pinned Node, one JSON object per line each way (see `stdio.ts`).
// `ProcessCore` is the `CoreBridge` that plugs it in behind the part's connection:
//
//   - it is started exactly as `CoreCommand` says: `node --disable-sigusr1 core.js`, an empty
//     environment, no inspector flag; a core that exits on its own is started again with backoff
//     (1 s to 10 s), until `stop()` (forget, quit);
//   - every call to the core is time-boxed; a core that does not answer in time is killed and
//     started again on the next call, so a stuck read can never hang the part;
//   - the part's manifest goes to the core on its own `manifest` envelope whenever it changes (and
//     first thing to a new core); a reply marked `resend` was refused under it and ran nothing;
//   - a JSON-RPC notification gets `.noReply` and is never sent;
//   - the exclusions window's chat list goes through a separate `control` envelope that a relay
//     message cannot produce, so Grover cannot ask for it;
//   - nothing the core prints is logged: the part logs codes and timings only;
//   - a send is its own `send` envelope with its own, longer box (AppleScript and
//     the 30 s read-back). Once its line is written, a core that dies or runs out of time answers
//     `unknown` (it may have sent), never "not sent": Grover never sends it again. A send the core
//     refused under its manifest (`resend`) was never handed to Messages: it is `.failure`.

/// how the core is started, from the part's bundle (`…/Grover.app/Contents`). The Node is
/// the pinned one in `MacOS/` (never this Mac's own), the core is `Resources/core.js`, and the
/// environment is empty: nothing `launchctl setenv` holds (`NODE_OPTIONS`, `NODE_*`, `DYLD_*`)
/// reaches it, and no inspector flag is ever passed.
public struct CoreCommand: Equatable, Sendable {
  public let executable: URL
  public let arguments: [String]
  public let environment: [String: String]

  public static func inBundle(contents: URL) -> CoreCommand {
    CoreCommand(
      executable: contents.appendingPathComponent("MacOS/node"),
      arguments: ["--disable-sigusr1", contents.appendingPathComponent("Resources/core.js").path],
      environment: [:])
  }
}

/// One running core: lines in, lines out.
public protocol CoreChannel: Sendable {
  func write(_ line: String) throws
  /// The next line the core wrote; nil when it has exited.
  func readLine() async -> String?
  func terminate()
}

public protocol CoreLauncher: Sendable {
  func launch() throws -> CoreChannel
}

/// A chat the exclusions window can add to "Chats Grover never reads".
public struct ChatChoice: Equatable, Sendable, Identifiable {
  public let id: String
  public let name: String
  public let excluded: Bool
  public init(id: String, name: String, excluded: Bool) { self.id = id; self.name = name; self.excluded = excluded }
}

/// How long the core gets for one call. Reads are bounded queries on a local file; this is only
/// the guard against a stuck one.
public let coreCallSeconds = 20.0
/// The most one request line may be (under a pipe's buffer, so a write never blocks).
public let maxEnvelopeBytes = 32_000
/// How long a send gets: AppleScript (45 s, the Automation prompt on a first send) and the 30 s
/// read-back, with room. Grover's own deadline for a send must be longer still (the API's send cap).
public let coreSendSeconds = 90.0

public actor ProcessCore: CoreBridge {
  private enum Exchange { case reply(JSONValue), timedOut, died, notWritten }

  private let launcher: CoreLauncher
  private let clock: Clock
  private let timeout: Double
  private let sendTimeout: Double
  private let log: PartLog

  private var channel: CoreChannel?
  private var reader: Task<Void, Never>?
  private var seq = 0
  /// Sends the core is working on: a read that runs out of time doesn't kill the core under them.
  private var sendsPending = 0
  private var generation = 0
  private var pending: [Int: CheckedContinuation<Exchange, Never>] = [:]
  private var timers: [Int: Task<Void, Never>] = [:]
  private var manifest: Manifest?
  private var stopped = false
  private var restarts = Backoff()
  private var onNudge: (@Sendable (Int) async -> Void)?

  public init(launcher: CoreLauncher, clock: Clock = SystemClock(), timeout: Double = coreCallSeconds,
              sendTimeout: Double = coreSendSeconds, log: PartLog) {
    self.launcher = launcher; self.clock = clock; self.timeout = timeout; self.sendTimeout = sendTimeout
    self.log = log
  }

  // MARK: CoreBridge

  public func tools() async -> [JSONValue] {
    let request = JSONValue.object([
      "jsonrpc": .string("2.0"), "id": .number(0), "method": .string("tools/list"),
    ])
    guard case .reply(let r) = await exchange(kind: "rpc", ["message": request]),
      case .object(let o)? = r["answer"], case .object(let result)? = o["result"],
      case .array(let tools)? = result["tools"]
    else { return [] }
    return tools
  }

  public func handle(_ request: JSONValue) async -> CoreOutcome {
    // A notification has no id and no answer: nothing is sent to the core.
    guard case .object(let o) = request, let id = o["id"], id != .null else { return .noReply }
    switch await exchange(kind: "rpc", ["message": request]) {
    case .reply(let r):
      let outcome: CoreOutcome
      if let f = r["failure"] { outcome = .failure(Self.failure(f)) }
      else if let answer = r["answer"] { outcome = answer == .null ? .noReply : .answer(answer) }
      else { outcome = .failure(.notSent) }
      return Self.refused(r) ? .refused(outcome) : outcome
    case .timedOut:
      // The core did not answer in the box: an error for this request, in JSON-RPC's own words.
      return .answer(.object([
        "jsonrpc": .string("2.0"), "id": id,
        "error": .object(["code": .number(-32000), "message": .string("Messages did not answer in time")]),
      ]))
    case .died, .notWritten:
      return .failure(.notSent)
    }
  }

  public func send(_ request: JSONValue) async -> CoreOutcome {
    guard case .object(let o) = request, let id = o["id"], id != .null,
      case .string(sendMethod)? = o["method"]
    else { return .failure(.notSent) }
    let unknown = CoreOutcome.answer(.object([
      "jsonrpc": .string("2.0"), "id": id, "result": .object(["kind": .string("unknown")]),
    ]))
    sendsPending += 1
    let result = await exchange(kind: "send", ["message": request], seconds: sendTimeout)
    sendsPending -= 1
    switch result {
    case .notWritten:
      return .failure(.notSent)  // the line never reached the core: nothing was sent
    case .reply(let r):
      // refused under the manifest before Messages was asked: nothing was sent.
      if Self.refused(r) {
        if let f = r["failure"] { return .refused(.failure(Self.failure(f))) }
        if let answer = r["answer"], answer != .null { return .refused(.answer(answer)) }
        return .refused(.failure(.notSent))
      }
      guard let answer = r["answer"], answer != .null, r["failure"] == nil else { return unknown }
      return .answer(answer)
    case .timedOut, .died:
      return unknown  // it may have gone; Grover never retries an unknown
    }
  }

  /// The chats the exclusions window can pick from (never a tool). nil when the core can't say (it
  /// is not running, Full Disk Access is missing, Messages is empty).
  public func chats() async -> [ChatChoice]? {
    guard case .reply(let r) = await exchange(kind: "control", ["op": .string("chats")]),
      case .array(let rows)? = r["chats"]
    else { return nil }
    return rows.compactMap { row in
      guard case .string(let id)? = row["id"], case .string(let name)? = row["name"] else { return nil }
      var excluded = false
      if case .bool(let b)? = row["excluded"] { excluded = b }
      return ChatChoice(id: id, name: name, excluded: excluded)
    }
  }

  /// the core guards every call with the part's latest manifest. Written now to a running
  /// core, and first thing to every core started later. The core answers nothing to it.
  public func setManifest(_ m: Manifest) async {
    manifest = m
    if let ch = channel { writeManifest(to: ch) }
  }

  /// the core's content-free nudge, `{"nudge":{"count":N}}` with no seq. Only
  /// the count is handed on; nothing else in the line is.
  public func setOnNudge(_ fn: @escaping @Sendable (Int) async -> Void) async { onNudge = fn }

  /// Starts the core now (once paired, after the manifest), so the watch runs without a first call.
  public func start() async { _ = ensureChannel() }

  /// Stops the core (forget, quit) and its restarts. The next call starts it again.
  public func stop() async {
    stopped = true
    drop(.died)
  }

  // MARK: the exchange

  private static func refused(_ r: JSONValue) -> Bool { r["resend"] == .bool(true) }

  private static func failure(_ f: JSONValue) -> PartFailure {
    if case .string("needs_permission")? = f["code"], case .string(let p)? = f["permission"],
      let kind = PermissionKind(rawValue: p) { return .needsPermission(kind) }
    if case .string("device_paused")? = f["code"] { return .devicePaused }
    return .notSent
  }

  private func writeManifest(to ch: CoreChannel) {
    guard let m = manifest,
      let mv = try? JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(m))
    else { return }
    seq += 1
    let envelope = JSONValue.object(["seq": .number(Double(seq)), "kind": .string("manifest"), "manifest": mv])
    let enc = JSONEncoder()
    enc.outputFormatting = [.sortedKeys]
    guard let data = try? enc.encode(envelope), let line = String(data: data, encoding: .utf8) else { return }
    try? ch.write(line)
  }

  private func exchange(kind: String, _ fields: [String: JSONValue], seconds: Double? = nil) async -> Exchange {
    guard let ch = ensureChannel() else { return .notWritten }
    seq += 1
    let s = seq
    var envelope = fields
    envelope["seq"] = .number(Double(s))
    envelope["kind"] = .string(kind)
    guard let data = try? JSONEncoder().encode(JSONValue.object(envelope)),
      let line = String(data: data, encoding: .utf8)
    else { return .notWritten }
    // A request this large is not Grover's (its inputs are tiny and bounded): refuse before the
    // blocking pipe write could stall the part behind a core that is busy and not reading.
    guard line.utf8.count <= maxEnvelopeBytes else { return .notWritten }
    let gen = generation
    let started = Date()
    let result: Exchange = await withCheckedContinuation { cont in
      pending[s] = cont
      timers[s] = Task { [clock, box = seconds ?? timeout] in
        try? await clock.sleep(seconds: box)
        self.expire(s)
      }
      do { try ch.write(line) } catch { resolve(s, .died) }
    }
    switch result {
    case .timedOut:
      log.log(.coreTimedOut, Int(Date().timeIntervalSince(started)))
      // A stuck core is killed, and every other call waiting on it ends; the next call starts a new
      // one. Only the core this call used: a newer one is left alone. Not while a send is in it
      // (that would turn a send that went into `unknown`): the send's own box ends it.
      if gen == generation, kind == "send" || sendsPending == 0 { drop(.died) }
    case .died:
      log.log(.coreDied)
      if gen == generation { drop(.died) }  // a dead or unwritable core is not reused
    case .reply, .notWritten: break
    }
    return result
  }

  private func ensureChannel() -> CoreChannel? {
    if let channel { return channel }
    stopped = false
    guard let ch = try? launcher.launch() else { log.log(.coreUnavailable); return nil }
    channel = ch
    log.log(.coreStarted)
    writeManifest(to: ch)
    generation += 1
    let gen = generation
    reader = Task { [weak self] in
      while let line = await ch.readLine() {
        await self?.received(line)
      }
      await self?.ended(gen)
    }
    return ch
  }

  private func received(_ line: String) {
    guard let data = line.data(using: .utf8), let v = try? JSONDecoder().decode(JSONValue.self, from: data)
    else { return }
    if v["seq"] == nil, case .number(let c)? = v["nudge"]?["count"], c >= 0, c <= 1_000_000, c == c.rounded() {
      if let fn = onNudge { Task { await fn(Int(c)) } }
      return
    }
    guard case .number(let n)? = v["seq"] else { return }
    restarts.reset()  // a core that answers is a good start
    resolve(Int(n), .reply(v))
  }

  /// The core's output ended: its calls end too, unless that core was already replaced. A core
  /// that exited on its own is started again after the backoff.
  private func ended(_ gen: Int) {
    guard gen == generation, channel != nil else { return }
    drop(.died)
    guard !stopped else { return }
    let wait = restarts.next()
    Task { [clock] in
      try? await clock.sleep(seconds: wait)
      await self.restart(after: gen)
    }
  }

  private func restart(after gen: Int) {
    // Not if it was stopped meanwhile, or a call already started a newer core.
    guard !stopped, channel == nil, generation == gen else { return }
    if ensureChannel() != nil { log.log(.coreRestarted) }
  }

  private func expire(_ s: Int) { resolve(s, .timedOut) }

  private func resolve(_ s: Int, _ result: Exchange) {
    timers.removeValue(forKey: s)?.cancel()
    pending.removeValue(forKey: s)?.resume(returning: result)
  }

  /// Ends the core process and answers every call still waiting on it.
  private func drop(_ result: Exchange) {
    channel?.terminate()
    channel = nil
    reader?.cancel()
    reader = nil
    for s in Array(pending.keys) { resolve(s, result) }
  }
}

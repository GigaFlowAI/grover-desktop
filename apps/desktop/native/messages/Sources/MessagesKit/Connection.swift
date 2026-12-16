import Foundation

// the
// part's own outbound socket as the texts child device. Hello right after connecting, with the
// protocol, the part's manifest (its permissions re-checked for every hello) and the core's tools;
// the whole manifest again on any change (Pause, a permission the core found missing), at most
// one a second; Pause answered `device_paused` before the core is asked; reconnect with a 1 s to
// 10 s backoff.

public enum ConnectionStatus: String, Equatable, Sendable {
  case unpaired
  case connecting
  case connected
  /// Offline or between attempts; the backoff is running.
  case reconnecting
  /// The device ended (Disconnect on the card, a reused refresh token, the person left).
  case ended
}

public actor PartConnection {
  private let tokens: TokenManager
  private let sockets: SocketFactory
  private let clock: Clock
  private let walker: PermissionWalker
  private let core: CoreBridge
  private let identity: PartIdentity
  private let log: PartLog
  private let now: @Sendable () -> Date
  private let onChange: @Sendable (ConnectionStatus) -> Void

  private var backoff = Backoff()
  private var current: SocketConnection?
  private var forceRefresh = false
  private var lastManifestAt: Date?
  private var manifestQueued = false
  public private(set) var paused = false
  public private(set) var status: ConnectionStatus = .reconnecting
  public private(set) var permissions: [PermissionKind: PermissionState] = [:]

  public init(
    tokens: TokenManager, sockets: SocketFactory, clock: Clock, walker: PermissionWalker,
    core: CoreBridge, identity: PartIdentity, log: PartLog, paused: Bool = false,
    now: @escaping @Sendable () -> Date = { Date() },
    onChange: @escaping @Sendable (ConnectionStatus) -> Void = { _ in }
  ) {
    self.tokens = tokens; self.sockets = sockets; self.clock = clock; self.walker = walker
    self.core = core; self.identity = identity; self.log = log; self.now = now; self.onChange = onChange
    self.paused = paused
  }

  private func set(_ s: ConnectionStatus) {
    // A stopped connection says nothing more (forget, or replaced by a new pairing).
    guard !Task.isCancelled else { return }
    status = s
    onChange(s)
  }

  /// The manifest as it stands: the last probe and the Pause switch.
  public func manifest() -> Manifest {
    PartManifest.build(identity: identity, permissions: permissions, paused: paused)
  }

  /// Pause stops reads and sends at once and tells Grover in the next manifest.
  public func setPaused(_ on: Bool) async {
    guard on != paused else { return }
    paused = on
    log.log(on ? .pausedOn : .pausedOff)
    await core.setManifest(manifest())
    await sendManifest()
  }

  /// the permissions probed again and the whole manifest sent,
  /// coalesced to at most one a second.
  public func refreshManifest() async {
    permissions = await walker.snapshot()
    log.log(.permissionChecked)
    await core.setManifest(manifest())
    await sendManifest()
  }

  /// The core gets the manifest as it stands now (a fresh probe, the current Pause); Grover gets it
  /// with the next hello or change. Read inside this actor, so it can't carry a stale Pause.
  public func syncCoreManifest() async {
    permissions = await walker.snapshot()
    await core.setManifest(manifest())
  }

  private func sendManifest() async {
    guard current != nil else { return }  // the next hello carries it
    if let last = lastManifestAt, now().timeIntervalSince(last) < 1 {
      guard !manifestQueued else { return }
      manifestQueued = true
      let wait = 1 - now().timeIntervalSince(last)
      Task { [clock] in
        try? await clock.sleep(seconds: wait)
        await self.flushManifest()
      }
      return
    }
    await flushManifest()
  }

  private func flushManifest() async {
    manifestQueued = false
    guard let c = current, let text = try? FrameCodec.encode(.manifest(manifest())) else { return }
    lastManifestAt = now()
    try? await c.send(text)
    log.log(.manifestSent)
  }

  /// Runs until cancelled or the device ends. Every failure is a reconnect, never a crash.
  public func run() async {
    log.log(.started)
    while !Task.isCancelled {
      let t: DeviceTokens
      do { t = try await tokens.accessToken(forceRefresh: forceRefresh); forceRefresh = false }
      catch TokenManager.Failure.unpaired { set(.unpaired); return }
      catch TokenManager.Failure.ended { set(.ended); return }
      catch { await wait(); continue }

      set(.connecting)
      log.log(.socketConnecting)
      let socket: SocketConnection
      do { socket = try await sockets.connect(host: t.host, accessToken: t.accessToken) }
      catch {
        if let e = error as? SocketClosed, isTokenFailure(e) { forceRefresh = true }
        await wait()
        continue
      }
      current = socket
      // Cancelling the run (forget) closes the socket: `receive()` ignores cancellation.
      let closed = await withTaskCancellationHandler { await serve(socket) } onCancel: { socket.close() }
      current = nil
      socket.close()
      log.log(.socketClosed, closed.code)
      if isTokenFailure(closed) { forceRefresh = true }
      await wait()
    }
  }

  private func wait() async {
    guard !Task.isCancelled else { return }
    set(.reconnecting)
    let s = backoff.next()
    log.log(.socketBackoff, Int(s))
    try? await clock.sleep(seconds: s)
  }

  /// One connected socket: hello, then calls until it ends.
  private func serve(_ socket: SocketConnection) async -> SocketClosed {
    do {
      permissions = await walker.snapshot()
      log.log(.permissionChecked)
      await core.setManifest(manifest())
      let tools = await core.tools()
      // Built last: a Pause pressed during the awaits above is in this hello.
      let hello = UpFrame.hello(protocol: deviceProtocol, manifest: manifest(), tools: tools)
      try await socket.send(try FrameCodec.encode(hello))
      log.log(.socketHello)
      backoff.reset()
      set(.connected)
      return try await withThrowingTaskGroup(of: Void.self, returning: SocketClosed.self) { group in
        while true {
          let text = try await socket.receive()
          // `welcome`, and any frame type this build doesn't know, is ignored.
          guard let down = FrameCodec.decodeDown(text) else { continue }
          log.log(.callReceived)
          group.addTask { await self.answer(down, on: socket) }
        }
      }
    } catch let e as SocketClosed {
      return e
    } catch {
      return SocketClosed(code: nil)
    }
  }

  private func answer(_ down: DownFrame, on socket: SocketConnection) async {
    // A notification has no answer (MCP's `notifications/initialized`): nothing goes back.
    if case .object(let o) = down.message, o["id"] == nil {
      if !paused { _ = await core.handle(down.message) }
      return
    }
    let frame: UpFrame
    let isSend = down.message["method"] == .string(sendMethod)
    if paused {
      log.log(.callRefusedPaused)
      frame = .rpcFailure(callId: down.callId, failure: .devicePaused)
    } else {
      // only Grover's send method takes the send path; everything else is a read.
      var outcome = isSend ? await core.send(down.message) : await core.handle(down.message)
      if case .refused(let inner) = outcome {
        // the core ran nothing under its manifest; Grover gets a fresh one.
        log.log(.callRefusedManifest)
        outcome = inner
        Task { await self.refreshManifest() }
      }
      switch outcome {
      case .answer(let m): frame = .rpcAnswer(callId: down.callId, message: m)
      case .failure(let f): frame = .rpcFailure(callId: down.callId, failure: f)
      case .noReply, .refused: return
      }
    }
    var out = try? FrameCodec.encode(frame)
    if (out?.utf8.count ?? 0) > maxFrameBytes {
      // Too large for the relay: answer rather than leave the call to time out. A read gets a
      // JSON-RPC error; a send gets `unknown` (it may have gone, so it is never an error a
      // caller could take as "not sent" and retry).
      let id = down.message["id"] ?? .null
      let reply: JSONValue = isSend
        ? .object(["jsonrpc": .string("2.0"), "id": id, "result": .object(["kind": .string("unknown")])])
        : .object([
          "jsonrpc": .string("2.0"), "id": id,
          "error": .object(["code": .number(-32000), "message": .string("Result too large")]),
        ])
      out = try? FrameCodec.encode(.rpcAnswer(callId: down.callId, message: reply))
    }
    guard let text = out else { return }
    try? await socket.send(text)
    log.log(.callAnswered)
  }

  /// the core's content-free nudge, forwarded as the `changed` frame (the count only), and
  /// only while connected and not paused.
  public func nudge(count: Int) async {
    guard !paused, status == .connected, let c = current, let text = try? FrameCodec.encode(.changed(count: count)) else { return }
    try? await c.send(text)
  }
}

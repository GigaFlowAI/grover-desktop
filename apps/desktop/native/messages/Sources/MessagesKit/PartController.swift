import Foundation

// the part's state machine behind the
// control commands. It holds the part's own connection (the texts child device), its pairing, Pause
// and the core; the launcher wires it to AppKit and the Mac. Started by launchd, it reconnects on
// its own when tokens are stored; the browser part quitting changes nothing here.

/// Ends the process so launchd starts it again (`restart`, after an app update).
public protocol Exiter: Sendable { func exit() async }
/// Asks Messages something harmless so macOS shows the Automation prompt, naming Grover.
public protocol AutomationCheck: Sendable { func ask() async }
/// The part's own small window of chats (names never leave the part).
public protocol ExclusionsWindow: Sendable { func show(_ chats: [ChatChoice]?) async }
/// Where Pause is kept across launches.
public protocol PauseStore: Sendable {
  func load() -> Bool
  func save(_ on: Bool)
}

public actor PartController: PartActions {
  public struct Deps: Sendable {
    public let store: TokenStore
    public let tokens: TokenManager
    public let sockets: SocketFactory
    public let clock: Clock
    public let walker: PermissionWalker
    public let core: CoreBridge
    public let chats: @Sendable () async -> [ChatChoice]?
    public let identity: PartIdentity
    public let pairing: PartPairing
    public let pause: PauseStore
    public let exiter: Exiter
    public let automation: AutomationCheck
    public let exclusions: ExclusionsWindow
    public let log: PartLog

    public init(store: TokenStore, tokens: TokenManager, sockets: SocketFactory, clock: Clock, walker: PermissionWalker,
                core: CoreBridge, chats: @escaping @Sendable () async -> [ChatChoice]?, identity: PartIdentity,
                pairing: PartPairing, pause: PauseStore, exiter: Exiter, automation: AutomationCheck,
                exclusions: ExclusionsWindow, log: PartLog) {
      self.store = store; self.tokens = tokens; self.sockets = sockets; self.clock = clock; self.walker = walker
      self.core = core; self.chats = chats; self.identity = identity; self.pairing = pairing; self.pause = pause
      self.exiter = exiter; self.automation = automation; self.exclusions = exclusions; self.log = log
    }
  }

  private let d: Deps
  private var connection: PartConnection?
  private var run: Task<Void, Never>?
  private var paused: Bool

  public init(_ deps: Deps) {
    d = deps
    paused = deps.pause.load()
  }

  /// At launch: dial out when a pairing is stored.
  public func start() {
    if (try? d.store.load()) ?? nil != nil { connect() }
  }

  public func currentConnection() -> PartConnection? { connection }

  private func connect() {
    run?.cancel()
    let c = PartConnection(tokens: d.tokens, sockets: d.sockets, clock: d.clock, walker: d.walker, core: d.core,
                           identity: d.identity, log: d.log, paused: paused)
    connection = c
    let core = d.core
    run = Task {
      await c.run()
      // The device ended (or was never paired): the core stops too; its watcher reads under the
      // part's Full Disk Access and has nothing to report to.
      let s = await c.status
      if s == .ended || s == .unpaired { await core.stop() }
    }
    // the core starts now, its manifest first, so its watch runs without waiting for a call;
    // its nudges go up as `changed` on this connection (only while connected and not paused). The
    // manifest is the connection's own as it stands when this runs (a fresh probe and the current
    // Pause), never values captured here, so a late task can't undo a Pause pressed meanwhile.
    Task {
      await core.setOnNudge { count in await c.nudge(count: count) }
      await c.syncCoreManifest()
      await core.start()
    }
  }

  // MARK: PartActions

  public func status() async -> PartStatus {
    let state: ConnectionStatus
    if let c = connection { state = await c.status }
    else { state = ((try? d.store.load()) ?? nil) == nil ? .unpaired : .reconnecting }
    return PartStatus(version: d.identity.version, state: state, paused: paused, permissions: await d.walker.snapshot())
  }

  public func pairBegin() async -> String { await d.pairing.begin() }

  public func pair(code: String) async -> ControlError? {
    do {
      _ = try await d.pairing.pair(code: code)
    } catch PairingError.declined { return .pairDeclined }
    catch PairingError.notBegun { return .pairNotBegun }
    catch PairingError.network { return .network }
    catch { return .pairRefused }  // refused, or another pair in flight (`busy`)
    connect()  // a new pairing replaces the old connection
    return nil
  }

  public func setPaused(_ on: Bool) async {
    paused = on
    d.pause.save(on)
    if let c = connection { await c.setPaused(on) }
  }

  public func showExclusions() async { await d.exclusions.show(await d.chats()) }

  public func checkAutomation() async {
    await d.automation.ask()
    if let c = connection { await c.refreshManifest() }
  }

  /// Turn off texts, Disconnect, or the desktop's own Disconnect: the connection and the core stop
  /// and the tokens go. The last person is kept, so re-pairing them needs no dialog.
  public func forget() async {
    run?.cancel()
    run = nil
    connection = nil
    await d.core.stop()
    try? d.store.clear()
    d.log.log(.forgotten)
  }

  public func restart() async {
    d.log.log(.restartAsked)
    await d.core.stop()
    await d.exiter.exit()
  }
}

import Foundation
import Testing
@testable import MessagesKit

// the core's content-free nudge, `{"nudge":{"count":N}}` with no seq,
// goes up as one `changed { count }` frame on the part's own socket, only while connected and not
// paused, and nothing else in the line is forwarded. The core starts once the part is paired (its
// manifest first), so the watch runs without waiting for a first call.

/// A core that nudges when asked (its handler is the one the part set).
final class NudgingCore: CoreBridge, @unchecked Sendable {
  let handler = Locked<(@Sendable (Int) async -> Void)?>(nil)
  let started = Locked(0)
  let manifests = Locked<[Manifest]>([])
  func tools() async -> [JSONValue] { [] }
  func handle(_ r: JSONValue) async -> CoreOutcome { .noReply }
  func setManifest(_ m: Manifest) async { manifests.with { $0.append(m) } }
  func start() async { started.with { $0 += 1 } }
  func setOnNudge(_ fn: @escaping @Sendable (Int) async -> Void) async { handler.with { $0 = fn } }
  func nudge(_ n: Int) async { await handler.get?(n) }
}

@Suite struct NudgeTests {
  @Test func test_a_nudge_line_reaches_the_handler_as_its_count_only() async {
    let ch = FakeChannel(reply: { line in
      // The core's watch nudges as soon as it runs (here: on the manifest envelope).
      line.contains("\"kind\":\"manifest\"")
        ? [#"{"nudge":{"count":3,"chat":"Ana"},"text":"secret"}"#, #"{"nudge":{"count":"x"}}"#, #"{"nudge":{"count":-1}}"#]
        : []
    })
    let launcher = FakeLauncher { _ in ch }
    let c = ProcessCore(launcher: launcher, clock: GateClock(), timeout: 20, log: PartLog(sink: MemorySink()))
    let got = Locked<[Int]>([])
    await c.setOnNudge { n in got.with { $0.append(n) } }
    await c.setManifest(PartManifest.build(identity: identity, permissions: granted, paused: false))
    await c.start()  // eager: no call needed
    #expect(launcher.channels.get.count == 1)
    #expect(lines(ch).first?["kind"] == .string("manifest"))
    #expect(await waitUntil { got.get == [3] })
    try? await Task.sleep(nanoseconds: 30_000_000)
    #expect(got.get == [3])  // the malformed ones were dropped
  }

  @Test func test_a_nudge_becomes_one_changed_frame_with_the_count_only() async {
    let s = FakeSocket()
    let conn = connection(s)
    let run = Task { await conn.run() }
    _ = await waitUntil { s.sent.get.count == 1 }
    try? await Task.sleep(nanoseconds: 20_000_000)
    await conn.nudge(count: 4)
    _ = await waitUntil { s.sent.get.count == 2 }
    run.cancel()
    #expect(s.sent.get.count == 2)
    #expect(s.sent.get[1] == #"{"count":4,"type":"changed"}"#)
  }

  @Test func test_a_paused_part_sends_no_nudge() async {
    let s = FakeSocket()
    let conn = connection(s, paused: true)
    let run = Task { await conn.run() }
    _ = await waitUntil { s.sent.get.count == 1 }
    try? await Task.sleep(nanoseconds: 20_000_000)
    await conn.nudge(count: 4)
    try? await Task.sleep(nanoseconds: 30_000_000)
    run.cancel()
    #expect(s.sent.get.count == 1)  // the hello only
    #expect(!s.frames.contains(.changed(count: 4)))
  }

  @Test func test_once_paired_the_core_starts_after_its_manifest_and_nudges_go_up() async {
    let core = NudgingCore()
    let s = FakeSocket()
    let log = PartLog(sink: MemorySink())
    let store = FakeStore(tokens())
    let pairing = PartPairing(host: "app.example.test", http: StubHTTP([]), store: store, confirm: FakeConfirm(true),
                              memory: FakeMemory(), device: device, log: log)
    let controller = PartController(.init(
      store: store, tokens: TokenManager(http: StubHTTP([]), store: store, log: log, now: { T0 }),
      sockets: FakeSockets([.socket(s)]), clock: FakeClock(limit: 1), walker: PermissionWalker(probe: FakeProbe(granted)),
      core: core, chats: { nil }, identity: identity, pairing: pairing, pause: FakePause(), exiter: FakeExiter(),
      automation: FakeAutomation(), exclusions: FakeWindow(), log: log))
    await controller.start()
    #expect(await waitUntil { core.started.get == 1 })
    #expect(!core.manifests.get.isEmpty)  // the manifest went first
    _ = await waitUntil { s.sent.get.count == 1 }
    try? await Task.sleep(nanoseconds: 20_000_000)
    await core.nudge(2)
    #expect(await waitUntil { s.frames.contains(.changed(count: 2)) })
  }
}

import Foundation
import Testing
@testable import MessagesKit

// Review fixes: a send's oversized answer is `unknown`;
// an ended device stops the core; the core's manifest is the connection's current one,
// so a late start can't undo a Pause.

@Suite struct ReviewFixesTests {
  @Test func test_an_oversized_answer_to_a_send_is_unknown_never_an_error() async {
    struct HugeSend: CoreBridge {
      func tools() async -> [JSONValue] { [] }
      func handle(_ r: JSONValue) async -> CoreOutcome { .noReply }
      func send(_ r: JSONValue) async -> CoreOutcome {
        .answer(.object(["jsonrpc": .string("2.0"), "id": r["id"] ?? .null,
                         "result": .object(["blob": .string(String(repeating: "x", count: maxFrameBytes + 10))])]))
      }
    }
    let s = FakeSocket()
    let conn = connection(s, core: HugeSend())
    let run = Task { await conn.run() }
    _ = await waitUntil { s.sent.get.count == 1 }
    s.push(SendRoutingTests.sendFrame)
    _ = await waitUntil { s.sent.get.count == 2 }
    run.cancel()
    guard case .rpcAnswer(_, let m)? = s.frames.last else { return fail("no answer") }
    #expect(m["result"] == .object(["kind": .string("unknown")]))
    #expect(m["error"] == nil)
    #expect(m["id"] == .number(8))
  }

  @Test func test_an_ended_device_stops_the_core() async {
    let store = FakeStore(tokens(expiresIn: 0))
    let rig = PartRig(store: store, http: StubHTTP([(401, "")]))
    await rig.controller.start()
    #expect(await waitUntil { rig.core.stops.get >= 1 })
    #expect(await rig.controller.status().state == .ended)
  }

  @Test func test_a_pause_pressed_before_the_core_starts_is_in_its_manifest() async {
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
    await controller.setPaused(true)  // before (or while) the start task runs
    #expect(await waitUntil { core.started.get == 1 })
    try? await Task.sleep(nanoseconds: 30_000_000)
    // Whatever order the tasks ran in, the last manifest the core holds is paused.
    #expect(core.manifests.get.last?.capabilities.values.allSatisfy { $0.paused } == true)
  }
}

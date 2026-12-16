import Foundation
import Testing
@testable import MessagesKit

// the part's own socket as the texts child device.

@Suite struct ConnectionTests {
  func make(_ sockets: FakeSockets, clock: FakeClock, store: FakeStore = FakeStore(tokens()), http: StubHTTP = StubHTTP([]),
            core: CoreBridge = EchoCore()) -> PartConnection {
    PartConnection(
      tokens: TokenManager(http: http, store: store, log: PartLog(sink: MemorySink()), now: { T0 }),
      sockets: sockets, clock: clock, walker: PermissionWalker(probe: FakeProbe(granted)),
      core: core, identity: identity, log: PartLog(sink: MemorySink()))
  }

  @Test func test_backoff_is_1_2_4_8_then_10_seconds() {
    var b = Backoff()
    #expect((0..<7).map { _ in b.next() } == [1, 2, 4, 8, 10, 10, 10])
    b.reset()
    #expect(b.next() == 1)
  }

  @Test func test_failed_connects_back_off_and_a_hello_starts_it_over() async {
    let good = FakeSocket()
    let sockets = FakeSockets([.fail(nil), .fail(nil), .fail(nil), .socket(good)])
    let clock = FakeClock(limit: 5)
    let conn = make(sockets, clock: clock)
    let run = Task { await conn.run() }
    _ = await waitUntil { good.sent.get.count == 1 }
    good.end(code: 1006)
    _ = await waitUntil { clock.sleeps.get.count >= 5 }
    run.cancel()
    #expect(Array(clock.sleeps.get.prefix(4)) == [1, 2, 4, 1])
  }

  @Test func test_the_hello_is_the_protocol_the_parts_manifest_and_the_cores_tools() async {
    let s = FakeSocket()
    let sockets = FakeSockets([.socket(s)])
    let conn = make(sockets, clock: FakeClock(limit: 1))
    let run = Task { await conn.run() }
    _ = await waitUntil { s.sent.get.count == 1 }
    run.cancel()
    #expect(sockets.connects.get[0].token == "grv_dt_a")
    #expect(sockets.connects.get[0].host == "app.example.test")
    guard case .hello(let p, let m, let tools)? = s.frames.first else { return fail("first frame is not a hello") }
    #expect(p == "1.2")
    #expect(tools.count == 1)
    #expect(m == PartManifest.build(identity: identity, permissions: granted, paused: false))
    // No pre-protocol fields: no helperVersion, permissions or paused at the top.
    let raw = try? JSONDecoder().decode(JSONValue.self, from: Data(s.sent.get[0].utf8))
    guard case .object(let top)? = raw else { return fail("not an object") }
    #expect(Set(top.keys) == ["type", "protocol", "manifest", "tools"])
  }

  @Test func test_a_call_is_answered_with_its_call_id_and_welcome_is_ignored() async throws {
    let s = FakeSocket()
    let conn = make(FakeSockets([.socket(s)]), clock: FakeClock(limit: 1))
    let run = Task { await conn.run() }
    _ = await waitUntil { s.sent.get.count == 1 }
    s.push(#"{"type":"welcome","protocol":"1.2","features":["hello"],"capabilities":{"texts.read":1}}"#)
    s.push(#"{"type":"something_newer","x":1}"#)
    s.push(sampleRequest)
    _ = await waitUntil { s.sent.get.count == 2 }
    run.cancel()
    guard case .rpcAnswer(let id, let m) = s.frames[1] else { return fail() }
    #expect(id == "0b6f6a54-2f4d-4f0e-8d54-6a1d7a6a3f10")
    #expect(m["id"] == .number(7))
  }

  @Test func test_a_token_close_refreshes_before_the_next_connect() async {
    let first = FakeSocket(), second = FakeSocket()
    let store = FakeStore(tokens())
    let http = StubHTTP([(200, tokenJSON(access: "grv_dt_new", refresh: "grv_drt_new", expires: "2099-01-01T00:00:00Z"))])
    let sockets = FakeSockets([.socket(first), .socket(second)])
    let conn = make(sockets, clock: FakeClock(limit: 2), store: store, http: http)
    let run = Task { await conn.run() }
    _ = await waitUntil { first.sent.get.count == 1 }
    first.end(code: 4001)
    _ = await waitUntil { second.sent.get.count == 1 }
    run.cancel()
    #expect(sockets.connects.get.map(\.token) == ["grv_dt_a", "grv_dt_new"])
  }

  @Test func test_an_ended_device_stops_the_loop() async {
    let store = FakeStore(tokens(expiresIn: 0))
    let conn = make(FakeSockets([]), clock: FakeClock(), store: store, http: StubHTTP([(401, "")]))
    await conn.run()
    #expect(await conn.status == .ended)
  }

  @Test func test_no_tokens_means_unpaired() async {
    let conn = make(FakeSockets([]), clock: FakeClock(), store: FakeStore())
    await conn.run()
    #expect(await conn.status == .unpaired)
  }

  @Test func test_disconnect_closes_the_live_socket_and_the_status_stays_quiet() async {
    let s = FakeSocket()
    let conn = connection(s)
    let run = Task { await conn.run() }
    _ = await waitUntil { s.sent.get.count == 1 }
    run.cancel()
    _ = await waitUntil { s.closed.get }
    #expect(s.closed.get)
    await run.value
    #expect(await conn.status == .connected)  // no "reconnecting" after a stop
  }

  @Test func test_a_notification_gets_no_answer() async {
    let s = FakeSocket()
    let conn = connection(s)
    let run = Task { await conn.run() }
    _ = await waitUntil { s.sent.get.count == 1 }
    s.push(#"{"type":"rpc","callId":"0b6f6a54-2f4d-4f0e-8d54-6a1d7a6a3f10","message":{"jsonrpc":"2.0","method":"notifications/initialized"}}"#)
    s.push(sampleRequest)
    _ = await waitUntil { s.sent.get.count == 2 }
    run.cancel()
    #expect(s.sent.get.count == 2)  // only the request was answered
  }
}

@Suite struct PauseTests {
  /// Pause is a whole manifest frame (no pause frame), and a call while paused is
  /// answered `device_paused` and never reaches the core.
  @Test func test_pause_sends_the_manifest_and_answers_device_paused_without_the_core() async throws {
    final class Spy: CoreBridge, @unchecked Sendable {
      let calls = Locked(0)
      let manifests = Locked<[Manifest]>([])
      func tools() async -> [JSONValue] { [] }
      func handle(_ r: JSONValue) async -> CoreOutcome { calls.with { $0 += 1 }; return .answer(.null) }
      func setManifest(_ m: Manifest) async { manifests.with { $0.append(m) } }
    }
    let spy = Spy()
    let s = FakeSocket()
    let conn = connection(s, core: spy)
    let run = Task { await conn.run() }
    _ = await waitUntil { s.sent.get.count == 1 }
    await conn.setPaused(true)
    _ = await waitUntil { s.sent.get.count == 2 }
    guard case .manifest(let m) = s.frames[1] else { return fail("no manifest frame") }
    #expect(m.capabilities.values.allSatisfy { $0.paused })
    #expect(spy.manifests.get.last?.capabilities["texts.read"]?.paused == true)
    s.push(sampleRequest)
    _ = await waitUntil { s.sent.get.count == 3 }
    run.cancel()
    #expect(s.frames[2] == .rpcFailure(callId: "0b6f6a54-2f4d-4f0e-8d54-6a1d7a6a3f10", failure: .devicePaused))
    #expect(spy.calls.get == 0)
  }

  @Test func test_a_pause_kept_across_a_relaunch_is_in_the_hello() async throws {
    let s = FakeSocket()
    let conn = connection(s, paused: true)
    let run = Task { await conn.run() }
    _ = await waitUntil { s.sent.get.count == 1 }
    run.cancel()
    guard case .hello(_, let m, _)? = s.frames.first else { return fail("no hello") }
    #expect(m.capabilities.values.allSatisfy { $0.paused })
  }

  @Test func test_manifest_frames_are_coalesced_to_one_a_second() async throws {
    let s = FakeSocket()
    let clock = GateClock()
    let conn = connection(s, clock: clock)
    let run = Task { await conn.run() }
    _ = await waitUntil { s.sent.get.count == 1 }
    await conn.setPaused(true)
    await conn.setPaused(false)
    await conn.setPaused(true)
    #expect(s.sent.get.count == 2)
    // The first went at once; the next two wait out the second and go as one, the latest state.
    clock.fire()
    _ = await waitUntil { s.sent.get.count == 3 }
    try? await Task.sleep(nanoseconds: 50_000_000)
    run.cancel()
    let manifests = s.frames.compactMap { f -> Manifest? in if case .manifest(let m) = f { return m } else { return nil } }
    #expect(manifests.count == 2)
    #expect(manifests.last?.capabilities["texts.send"]?.paused == true)
  }
}

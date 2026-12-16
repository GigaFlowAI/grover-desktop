import Foundation
import Testing
@testable import MessagesKit

// the part's send path. A send is its own
// envelope, only for Grover's send method; once its line is written, a core that dies or runs out of
// time answers `unknown`, never "not sent". Fakes only: no Node, no Messages, no AppleScript.

/// Answers every `send` line with the outcome JSON given (rpc lines get nothing).
func answeringSends(_ outcome: String) -> @Sendable (String) -> [String] {
  { line in
    guard let v = try? JSONDecoder().decode(JSONValue.self, from: Data(line.utf8)),
      case .number(let seq)? = v["seq"], case .string("send")? = v["kind"], let m = v["message"],
      case .number(let id)? = m["id"]
    else { return [] }
    return [#"{"seq":\#(Int(seq)),"answer":{"jsonrpc":"2.0","id":\#(Int(id)),"result":\#(outcome)}}"#]
  }
}

func sendRequest(_ id: Int, method: String = sendMethod) -> JSONValue {
  .object(["jsonrpc": .string("2.0"), "id": .number(Double(id)), "method": .string(method),
           "params": .object(["conversationId": .string("iMessage;-;+15550100"), "text": .string("On my way"),
                              "idempotencyKey": .string("cfm_key_0001")])])
}

private func kinds(_ ch: FakeChannel) -> [JSONValue?] {
  ch.written.get.map { (try? JSONDecoder().decode(JSONValue.self, from: Data($0.utf8)))?["kind"] }
}

@Suite struct SendPathTests {
  func core(_ launcher: FakeLauncher, clock: Clock = GateClock()) -> ProcessCore {
    ProcessCore(launcher: launcher, clock: clock, timeout: 20, sendTimeout: 90, log: PartLog(sink: MemorySink()))
  }

  @Test func test_a_send_goes_on_its_own_envelope_and_its_outcome_comes_back() async {
    let ch = FakeChannel(reply: answeringSends(#"{"kind":"sent","guid":"g-1","at":"2026-11-30T12:00:01.000Z","service":"iMessage"}"#))
    let c = core(FakeLauncher { _ in ch })
    guard case .answer(let a) = await c.send(sendRequest(5)) else { return fail("expected an answer") }
    #expect(a["id"] == .number(5))
    #expect(a["result"]?["guid"] == .string("g-1"))
    #expect(kinds(ch) == [.string("send")])
  }

  @Test func test_the_read_path_never_writes_a_send_envelope_and_the_send_path_takes_only_the_send_method() async {
    let ch = FakeChannel(reply: answering())
    let c = core(FakeLauncher { _ in ch })
    // A send method through handle() is an rpc line: the core answers it "Method not found".
    _ = await c.handle(sendRequest(1))
    // Anything but the send method through send() is refused before a line is written.
    #expect(await c.send(sendRequest(2, method: "tools/call")) == .failure(.notSent))
    #expect(await c.send(.object(["jsonrpc": .string("2.0"), "method": .string(sendMethod)])) == .failure(.notSent))
    #expect(kinds(ch) == [.string("rpc")])
  }

  @Test func test_a_send_that_runs_out_of_time_is_unknown_never_not_sent() async {
    let silent = FakeChannel(reply: { _ in [] })
    let clock = GateClock()
    let c = core(FakeLauncher { _ in silent }, clock: clock)
    let call = Task { await c.send(sendRequest(3)) }
    #expect(await waitUntil { silent.written.get.count == 1 })
    clock.fire()
    guard case .answer(let a) = await call.value else { return fail("expected unknown") }
    #expect(a["result"] == .object(["kind": .string("unknown")]))
    #expect(a["id"] == .number(3))
  }

  @Test func test_a_core_that_dies_mid_send_is_unknown() async {
    let ch = FakeChannel(reply: { _ in [] })
    let c = core(FakeLauncher { _ in ch })
    let call = Task { await c.send(sendRequest(4)) }
    #expect(await waitUntil { ch.written.get.count == 1 })
    ch.exit()
    guard case .answer(let a) = await call.value else { return fail("expected unknown") }
    #expect(a["result"] == .object(["kind": .string("unknown")]))
  }

  @Test func test_a_read_that_runs_out_of_time_does_not_kill_the_core_under_a_send() async {
    /// Only the read's 20 s box ends; the send's 90 s box never does in this test.
    final class ReadBoxOnly: Clock, @unchecked Sendable {
      func sleep(seconds: Double) async throws {
        if seconds < 30 { try await Task.sleep(nanoseconds: 5_000_000); return }
        while !Task.isCancelled { try await Task.sleep(nanoseconds: 2_000_000) }
      }
    }
    let ch = FakeChannel(reply: { _ in [] })
    let c = ProcessCore(launcher: FakeLauncher { _ in ch }, clock: ReadBoxOnly(), timeout: 20, sendTimeout: 90,
                        log: PartLog(sink: MemorySink()))
    let send = Task { await c.send(sendRequest(9)) }
    #expect(await waitUntil { ch.written.get.count == 1 })
    guard case .answer(let r) = await c.handle(rpc(10)) else { return fail("expected a timeout answer") }
    #expect(r["error"]?["code"] == .number(-32000))
    // The read ran out of time, but the core (and the send in it) lives on.
    #expect(!ch.terminated.get)
    ch.exit()
    guard case .answer(let a) = await send.value else { return fail("expected unknown") }
    #expect(a["result"] == .object(["kind": .string("unknown")]))
  }

  @Test func test_a_core_that_never_started_sent_nothing() async {
    let c = core(FakeLauncher { _ in nil })
    #expect(await c.send(sendRequest(6)) == .failure(.notSent))
  }

  @Test func test_a_bridge_without_a_send_path_sends_nothing() async {
    #expect(await NoCore().send(sendRequest(7)) == .failure(.notSent))
  }
}

@Suite struct SendRoutingTests {
  final class Spy: CoreBridge, @unchecked Sendable {
    let reads = Locked(0)
    let sends = Locked(0)
    func tools() async -> [JSONValue] { [] }
    func handle(_ r: JSONValue) async -> CoreOutcome { reads.with { $0 += 1 }; return .answer(.null) }
    func send(_ r: JSONValue) async -> CoreOutcome {
      sends.with { $0 += 1 }
      return .answer(.object(["jsonrpc": .string("2.0"), "id": r["id"] ?? .null, "result": .object(["kind": .string("unknown")])]))
    }
  }
  static let sendFrame = #"{"type":"rpc","callId":"0b6f6a54-2f4d-4f0e-8d54-6a1d7a6a3f11","message":{"jsonrpc":"2.0","id":8,"method":"grover/send_message","params":{"conversationId":"c","text":"t","idempotencyKey":"cfm_key_0001"}}}"#

  func run(_ spy: Spy, pause: Bool) async throws -> FakeSocket {
    let s = FakeSocket()
    let conn = PartConnection(
      tokens: TokenManager(http: StubHTTP([]), store: FakeStore(tokens()), log: PartLog(sink: MemorySink()), now: { T0 }),
      sockets: FakeSockets([.socket(s)]), clock: FakeClock(limit: 1),
      walker: PermissionWalker(probe: FakeProbe([:])), core: spy, identity: identity, log: PartLog(sink: MemorySink()))
    let task = Task { await conn.run() }
    _ = await waitUntil { s.sent.get.count == 1 }
    var expected = 2
    if pause { await conn.setPaused(true); expected = 3; _ = await waitUntil { s.sent.get.count == 2 } }
    s.push(Self.sendFrame)
    s.push(sampleRequest)
    _ = await waitUntil { s.sent.get.count == expected + 1 }
    task.cancel()
    return s
  }

  @Test func test_the_send_method_goes_to_the_send_path_and_a_read_to_the_read_path() async throws {
    let spy = Spy()
    _ = try await run(spy, pause: false)
    #expect(spy.sends.get == 1)
    #expect(spy.reads.get == 1)
  }

  @Test func test_a_send_while_paused_is_refused_before_the_core() async throws {
    let spy = Spy()
    let s = try await run(spy, pause: true)
    #expect(spy.sends.get == 0)
    let frames = s.sent.get.dropFirst(2).compactMap { try? JSONDecoder().decode(UpFrame.self, from: Data($0.utf8)) }
    #expect(frames.contains(.rpcFailure(callId: "0b6f6a54-2f4d-4f0e-8d54-6a1d7a6a3f11", failure: .devicePaused)))
  }
}

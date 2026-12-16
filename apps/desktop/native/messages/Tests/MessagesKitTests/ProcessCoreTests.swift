import Foundation
import Testing
@testable import MessagesKit

// the part launcher's end of the TypeScript core, with a fake process. No test
// starts Node, reads Messages or touches a real Application Support folder.

/// A core that answers each written line with the lines `reply` returns (none: it stays silent).
final class FakeChannel: CoreChannel, @unchecked Sendable {
  let written = Locked<[String]>([])
  let terminated = Locked(false)
  let failWrites = Locked(false)
  private let reply: @Sendable (String) -> [String]
  private let cont: AsyncStream<String>.Continuation
  private let iterator: Locked<AsyncStream<String>.AsyncIterator>
  init(reply: @escaping @Sendable (String) -> [String]) {
    self.reply = reply
    let (s, c) = AsyncStream<String>.makeStream()
    cont = c
    iterator = Locked(s.makeAsyncIterator())
  }
  func write(_ line: String) throws {
    if failWrites.get { throw CocoaError(.fileWriteUnknown) }
    written.with { $0.append(line) }
    for l in reply(line) { cont.yield(l) }
  }
  func readLine() async -> String? {
    var it = iterator.get
    let v = await it.next()
    iterator.with { $0 = it }
    return v
  }
  func terminate() { terminated.with { $0 = true }; cont.finish() }
  /// The core process exits on its own.
  func exit() { cont.finish() }
}

final class FakeLauncher: CoreLauncher, @unchecked Sendable {
  private let make: @Sendable (Int) -> FakeChannel?
  let channels = Locked<[FakeChannel]>([])
  init(_ make: @escaping @Sendable (Int) -> FakeChannel?) { self.make = make }
  func launch() throws -> CoreChannel {
    let n = channels.get.count
    guard let ch = make(n) else { throw CocoaError(.fileNoSuchFile) }
    channels.with { $0.append(ch) }
    return ch
  }
}

/// A clock whose sleeps end only when the test says so.
final class GateClock: Clock, @unchecked Sendable {
  private let open = Locked(false)
  func fire() { open.with { $0 = true } }
  func sleep(seconds: Double) async throws {
    while !open.get { try await Task.sleep(nanoseconds: 2_000_000) }
  }
}

/// Echoes `{"seq":n,"answer":{"jsonrpc":"2.0","id":<id>,"result":{...}}}` for every rpc line.
func answering(_ result: String = #"{"ok":true}"#) -> @Sendable (String) -> [String] {
  { line in
    guard let v = try? JSONDecoder().decode(JSONValue.self, from: Data(line.utf8)),
      case .number(let seq)? = v["seq"], case .string("rpc")? = v["kind"], let m = v["message"]
    else { return [] }
    var id = "null"
    if case .number(let n)? = m["id"] { id = String(Int(n)) }
    return [#"{"seq":\#(Int(seq)),"answer":{"jsonrpc":"2.0","id":\#(id),"result":\#(result)}}"#]
  }
}

func rpc(_ id: Int, _ method: String = "tools/call") -> JSONValue {
  .object(["jsonrpc": .string("2.0"), "id": .number(Double(id)), "method": .string(method),
           "params": .object(["name": .string("list_conversations"), "arguments": .object([:])])])
}

@Suite struct ProcessCoreTests {
  func core(_ launcher: FakeLauncher, clock: Clock = GateClock(), sink: MemorySink = MemorySink()) -> ProcessCore {
    ProcessCore(launcher: launcher, clock: clock, timeout: 20, log: PartLog(sink: sink))
  }

  @Test func test_the_hello_tools_are_the_cores_tools_list() async {
    let launcher = FakeLauncher { _ in FakeChannel(reply: answering(#"{"tools":[{"name":"list_conversations"},{"name":"changes_since"}]}"#)) }
    let tools = await core(launcher).tools()
    #expect(tools.count == 2)
    #expect(tools.first?["name"] == .string("list_conversations"))
  }

  @Test func test_a_request_is_answered_by_the_core_and_an_rpc_is_never_a_control_line() async {
    let ch = FakeChannel(reply: answering())
    let c = core(FakeLauncher { _ in ch })
    guard case .answer(let a) = await c.handle(rpc(7)) else { fail("expected an answer"); return }
    #expect(a["id"] == .number(7))
    #expect(a["result"] == .object(["ok": .bool(true)]))
    // Whatever a relay message says, the line on the pipe is kind "rpc": the exclusions window's control path
    // cannot be reached from Grover.
    let hostile = JSONValue.object(["jsonrpc": .string("2.0"), "id": .number(8), "method": .string("control"),
                                    "kind": .string("control"), "op": .string("chats")])
    _ = await c.handle(hostile)
    for line in ch.written.get {
      let v = try? JSONDecoder().decode(JSONValue.self, from: Data(line.utf8))
      #expect(v?["kind"] == .string("rpc"))
    }
  }

  @Test func test_a_notification_gets_noReply_and_is_never_sent() async {
    let ch = FakeChannel(reply: answering())
    let c = core(FakeLauncher { _ in ch })
    let note = JSONValue.object(["jsonrpc": .string("2.0"), "method": .string("notifications/initialized")])
    #expect(await c.handle(note) == .noReply)
    #expect(await c.handle(.object(["jsonrpc": .string("2.0"), "id": .null, "method": .string("x")])) == .noReply)
    #expect(ch.written.get.isEmpty)
  }

  @Test func test_a_core_that_does_not_answer_in_time_is_cut_off_killed_and_started_again() async {
    let silent = FakeChannel(reply: { _ in [] })
    let second = FakeChannel(reply: answering())
    let launcher = FakeLauncher { n in n == 0 ? silent : second }
    let clock = GateClock()
    let sink = MemorySink()
    let c = core(launcher, clock: clock, sink: sink)
    let call = Task { await c.handle(rpc(1)) }
    #expect(await waitUntil { silent.written.get.count == 1 })
    clock.fire()
    guard case .answer(let a) = await call.value else { fail("expected a JSON-RPC error answer"); return }
    #expect(a["id"] == .number(1))
    #expect(a["error"]?["code"] == .number(-32000))
    #expect(silent.terminated.get)
    // The next call starts a new core and works (the clock stays fired, but a reply wins the race).
    guard case .answer(let b) = await c.handle(rpc(2)) else { fail("expected an answer from the new core"); return }
    #expect(b["id"] == .number(2))
    #expect(launcher.channels.get.count == 2)
    #expect(sink.lines.get.contains { $0.hasPrefix("core_timed_out") })
  }

  @Test func test_an_oversized_request_is_refused_before_it_is_written() async {
    let ch = FakeChannel(reply: answering())
    let c = core(FakeLauncher { _ in ch })
    let big = JSONValue.object(["jsonrpc": .string("2.0"), "id": .number(1), "method": .string("tools/call"),
                                "params": .object(["blob": .string(String(repeating: "x", count: 40_000))])])
    #expect(await c.handle(big) == .failure(.notSent))
    #expect(ch.written.get.isEmpty)
    #expect(!ch.terminated.get)
  }

  @Test func test_a_core_that_cannot_be_written_to_is_dropped_and_started_again() async {
    let dead = FakeChannel(reply: { _ in [] })
    dead.failWrites.with { $0 = true }
    let live = FakeChannel(reply: answering())
    let launcher = FakeLauncher { n in n == 0 ? dead : live }
    let c = core(launcher)
    #expect(await c.handle(rpc(1)) == .failure(.notSent))
    #expect(dead.terminated.get)
    guard case .answer = await c.handle(rpc(2)) else { fail("expected the new core to answer"); return }
    #expect(launcher.channels.get.count == 2)
  }

  @Test func test_a_core_that_exits_mid_call_is_not_sent() async {
    let ch = FakeChannel(reply: { _ in [] })
    let c = core(FakeLauncher { _ in ch })
    let call = Task { await c.handle(rpc(1)) }
    #expect(await waitUntil { ch.written.get.count == 1 })
    ch.exit()
    #expect(await call.value == .failure(.notSent))
  }

  @Test func test_a_missing_Full_Disk_Access_answer_is_a_typed_needs_permission() async {
    let ch = FakeChannel(reply: { line in
      guard let v = try? JSONDecoder().decode(JSONValue.self, from: Data(line.utf8)), case .number(let s)? = v["seq"] else { return [] }
      return [#"{"seq":\#(Int(s)),"failure":{"code":"needs_permission","permission":"full_disk_access"}}"#]
    })
    #expect(await core(FakeLauncher { _ in ch }).handle(rpc(1)) == .failure(.needsPermission(.fullDiskAccess)))
  }

  @Test func test_a_core_that_cannot_start_offers_no_tools_and_is_not_sent() async {
    let sink = MemorySink()
    let c = core(FakeLauncher { _ in nil }, sink: sink)
    #expect(await c.tools().isEmpty)
    #expect(await c.handle(rpc(1)) == .failure(.notSent))
    #expect(sink.lines.get.contains("core_unavailable"))
  }

  @Test func test_the_window_lists_chats_through_the_control_line() async {
    let ch = FakeChannel(reply: { line in
      guard let v = try? JSONDecoder().decode(JSONValue.self, from: Data(line.utf8)), case .number(let s)? = v["seq"],
        case .string("control")? = v["kind"] else { return [] }
      return [#"{"seq":\#(Int(s)),"chats":[{"id":"iMessage;-;+1555","name":"Ana","excluded":false},{"id":"g1","name":"Family","excluded":true}]}"#]
    })
    let chats = await core(FakeLauncher { _ in ch }).chats()
    #expect(chats == [ChatChoice(id: "iMessage;-;+1555", name: "Ana", excluded: false), ChatChoice(id: "g1", name: "Family", excluded: true)])
  }

  @Test func test_the_log_holds_codes_only_never_what_the_core_said() async {
    let sink = MemorySink()
    let ch = FakeChannel(reply: answering(#"{"secret":"Dinner with Ana at 7"}"#))
    _ = await core(FakeLauncher { _ in ch }, sink: sink).handle(rpc(1))
    #expect(!sink.lines.get.isEmpty)
    for l in sink.lines.get { #expect(!l.contains("Dinner") && !l.contains("Ana")) }
  }
}

@Suite struct ExcludedChatsFileTests {
  func tempURL() -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("ptx-\(UUID().uuidString)/excluded-chats.json")
  }

  @Test func test_a_chat_is_added_and_removed_in_the_shape_the_core_reads() throws {
    let f = ExcludedChatsFile(url: tempURL())
    try f.set("iMessage;+;chat-family", excluded: true)
    try f.set("iMessage;-;+15550100", excluded: true)
    try f.set("iMessage;+;chat-family", excluded: true)  // twice is once
    let text = try String(contentsOf: f.url, encoding: .utf8)
    #expect(text == #"{"chatIds":["iMessage;+;chat-family","iMessage;-;+15550100"]}"#)
    try f.set("iMessage;+;chat-family", excluded: false)
    #expect(f.load().chatIds == ["iMessage;-;+15550100"])
  }

  @Test func test_a_file_that_does_not_parse_is_left_alone_not_overwritten() throws {
    let url = tempURL()
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data("{broken".utf8).write(to: url)
    #expect(throws: (any Error).self) { try ExcludedChatsFile(url: url).set("x", excluded: true) }
    #expect(try String(contentsOf: url, encoding: .utf8) == "{broken")
  }

  @Test func test_a_broken_file_is_reported_unreadable_a_missing_or_good_one_is_not() throws {
    let url = tempURL()
    #expect(!ExcludedChatsFile(url: url).isUnreadable())
    try ExcludedChatsFile(url: url).set("x", excluded: true)
    #expect(!ExcludedChatsFile(url: url).isUnreadable())
    try Data("{broken".utf8).write(to: url)
    #expect(ExcludedChatsFile(url: url).isUnreadable())
  }
}

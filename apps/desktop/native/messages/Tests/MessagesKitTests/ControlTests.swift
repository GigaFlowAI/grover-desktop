import Foundation
import Testing
@testable import MessagesKit

// the control socket and its commands.
// Edge cases
// (moved here: the app restarts the part when `status` reports another version).

final class FakeActions: PartActions, @unchecked Sendable {
  let calls = Locked<[String]>([])
  let pairResult: ControlError?
  init(pairResult: ControlError? = nil) { self.pairResult = pairResult }
  func status() async -> PartStatus {
    PartStatus(version: "1.4.0", state: .connected, paused: calls.get.contains("pause"), permissions: granted)
  }
  func pairBegin() async -> String { calls.with { $0.append("pair_begin") }; return PKCE.challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk") }
  func pair(code: String) async -> ControlError? { calls.with { $0.append("pair \(code)") }; return pairResult }
  func setPaused(_ on: Bool) async { calls.with { $0.append(on ? "pause" : "resume") } }
  func showExclusions() async { calls.with { $0.append("show_exclusions") } }
  func checkAutomation() async { calls.with { $0.append("check_automation") } }
  func forget() async { calls.with { $0.append("forget") } }
  func restart() async { calls.with { $0.append("restart") } }
}

func decode(_ line: String?) -> JSONValue? {
  line.flatMap { try? JSONDecoder().decode(JSONValue.self, from: Data($0.utf8)) }
}

/// Every key anywhere in a JSON value.
func keys(_ v: JSONValue?) -> Set<String> {
  switch v {
  case .object(let o)?: return o.reduce(into: Set(o.keys)) { $0.formUnion(keys($1.value)) }
  case .array(let a)?: return a.reduce(into: Set<String>()) { $0.formUnion(keys($1)) }
  default: return []
  }
}

@Suite struct ControlCommandTests {
  func dispatcher(_ a: FakeActions, sink: MemorySink = MemorySink()) -> ControlDispatcher {
    ControlDispatcher(actions: a, log: PartLog(sink: sink))
  }

  @Test func test_the_status_fixture_request_is_answered_like_the_answer_fixture() async throws {
    let line = try compact(String(contentsOf: protocolFixtures.appendingPathComponent("control/request-status.json"), encoding: .utf8))
    let answer = decode(await dispatcher(FakeActions()).answer(line))
    let expected = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: protocolFixtures.appendingPathComponent("control/answer-status.json")))
    // Same shape as the protocol's fixture: the same keys at every level.
    #expect(keys(answer) == keys(expected))
    #expect(answer?["status"]?["protocol"] == .string("1.2"))
    #expect(answer?["status"]?["version"] == .string("1.4.0"))
  }

  @Test func test_pair_begin_answers_the_challenge_like_the_fixture() async throws {
    let line = try compact(String(contentsOf: protocolFixtures.appendingPathComponent("control/request-pair-begin.json"), encoding: .utf8))
    let answer = decode(await dispatcher(FakeActions()).answer(line))
    let expected = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: protocolFixtures.appendingPathComponent("control/answer-challenge.json")))
    #expect(answer == expected)
  }

  @Test func test_pair_carries_the_code_and_a_decline_is_pair_declined() async throws {
    let a = FakeActions(pairResult: .pairDeclined)
    let line = try compact(String(contentsOf: protocolFixtures.appendingPathComponent("control/request-pair.json"), encoding: .utf8))
    let answer = decode(await dispatcher(a).answer(line))
    let expected = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: protocolFixtures.appendingPathComponent("control/answer-declined.json")))
    #expect(answer == expected)
    #expect(a.calls.get == ["pair K7M2P9QX"])
  }

  @Test func test_each_of_the_other_commands_runs_its_action_and_answers_the_status() async {
    let a = FakeActions()
    let d = dispatcher(a)
    for (i, cmd) in ["pause", "resume", "show_exclusions", "check_automation", "forget"].enumerated() {
      let answer = decode(await d.answer(#"{"v":1,"id":\#(i),"cmd":"\#(cmd)"}"#))
      #expect(answer?["ok"] == .bool(true) && answer?["id"] == .number(Double(i)) && answer?["status"] != nil, "\(cmd)")
    }
    #expect(a.calls.get == ["pause", "resume", "show_exclusions", "check_automation", "forget"])
  }

  @Test func test_restart_answers_its_version_then_exits() async {
    let a = FakeActions()
    let answer = decode(await dispatcher(a).answer(#"{"v":1,"id":9,"cmd":"restart"}"#))
    #expect(answer?["status"]?["version"] == .string("1.4.0"))  // the app compares it with its own
    #expect(await waitUntil { a.calls.get == ["restart"] })
  }

  @Test func test_a_bad_line_is_bad_request_when_its_id_is_readable_else_the_connection_closes() async {
    let sink = MemorySink()
    let d = dispatcher(FakeActions(), sink: sink)
    for bad in [#"{"v":1,"id":4,"cmd":"read_chats"}"#, #"{"v":2,"id":4,"cmd":"status"}"#,
                #"{"v":1,"id":4,"cmd":"status","host":"evil.example"}"#, #"{"v":1,"id":4,"cmd":"pair","code":"x"}"#,
                #"{"v":1,"id":4,"cmd":"pause","code":"ABCDEFGH"}"#] {
      #expect(decode(await d.answer(bad)) == decode(#"{"v":1,"id":4,"ok":false,"error":"bad_request"}"#), "\(bad)")
    }
    #expect(await d.answer("not json") == nil)
    #expect(await d.answer(#"{"v":1,"cmd":"status"}"#) == nil)
    #expect(await d.answer(String(repeating: " ", count: 5000)) == nil)
    #expect(sink.lines.get.contains("control_bad_request"))
  }

  @Test func test_no_answer_ever_carries_content_a_token_or_the_verifier() async {
    let d = dispatcher(FakeActions())
    var all = Set<String>()
    for cmd in ControlCommand.allCases {
      let line = cmd == .pair ? #"{"v":1,"id":1,"cmd":"pair","code":"ABCDEFGH"}"# : #"{"v":1,"id":1,"cmd":"\#(cmd.rawValue)"}"#
      all.formUnion(keys(decode(await d.answer(line))))
    }
    #expect(all.isSubset(of: ["v", "id", "ok", "error", "status", "challenge", "version", "protocol", "state",
                              "paused", "permissions", "full_disk_access", "automation_messages"]))
  }

  @Test func test_the_requirement_is_the_browser_parts_id_and_team_and_fails_closed() {
    #expect(ControlRequirement.string(build: .release, teamID: "AB12CD34EF")
      == #"anchor apple generic and identifier "ai.trygrover.desktop" and certificate leaf[subject.OU] = "AB12CD34EF""#)
    #expect(ControlRequirement.string(build: .release, teamID: nil) == nil)
    #expect(ControlRequirement.string(build: .release, teamID: "x\" or true") == nil)
  }

  @Test func test_the_dev_requirement_pins_the_grover_dev_certificate_and_fails_closed_without_it() {
    let hash = "0123456789abcdef0123456789ABCDEF01234567"
    #expect(ControlRequirement.string(build: .dev, teamID: nil, devCertHash: hash)
      == #"identifier "ai.trygrover.desktop.dev" and certificate leaf = H"0123456789ABCDEF0123456789ABCDEF01234567""#)
    // The dev part ignores a team: only the certificate the dev app is signed with is answered.
    #expect(ControlRequirement.string(build: .dev, teamID: "AB12CD34EF", devCertHash: hash)?.contains("subject.OU") == false)
    // No certificate (an ad hoc build): an identifier alone is any process's claim, so no one.
    for missing in [nil, "", "   ", "0123", String(repeating: "g", count: 40), hash + "00",
                    #"0123456789ABCDEF0123456789ABCDEF01234567" or identifier "x""#] {
      #expect(ControlRequirement.string(build: .dev, teamID: nil, devCertHash: missing) == nil)
    }
    #expect(ControlRequirement.string(build: .dev, teamID: "AB12CD34EF") == nil)
    // A release part never takes the dev pin in place of its team.
    #expect(ControlRequirement.string(build: .release, teamID: nil, devCertHash: hash) == nil)
  }

  @Test func test_a_release_part_with_no_team_pins_this_macs_certificate_and_a_team_always_wins() {
    let hash = "0123456789abcdef0123456789ABCDEF01234567"
    #expect(ControlRequirement.string(build: .release, teamID: "TEAMID", localCertHash: hash)
      == #"identifier "ai.trygrover.desktop" and certificate leaf = H"0123456789ABCDEF0123456789ABCDEF01234567""#)
    #expect(ControlRequirement.string(build: .release, teamID: nil, localCertHash: " \(hash)\n")?.hasSuffix(#"H"0123456789ABCDEF0123456789ABCDEF01234567""#) == true)
    // A team, once the release is signed by Apple, wins over any pinned certificate.
    #expect(ControlRequirement.string(build: .release, teamID: "AB12CD34EF", localCertHash: hash)
      == #"anchor apple generic and identifier "ai.trygrover.desktop" and certificate leaf[subject.OU] = "AB12CD34EF""#)
    // Neither a team nor a certificate: no one.
    for missing in [nil, "", "0123", String(repeating: "g", count: 40), hash + "00",
                    #"0123456789ABCDEF0123456789ABCDEF01234567" or identifier "x""#] {
      #expect(ControlRequirement.string(build: .release, teamID: "TEAMID", localCertHash: missing) == nil)
    }
    // A dev part never takes the release pin, nor the release the dev one.
    #expect(ControlRequirement.string(build: .dev, teamID: nil, localCertHash: hash) == nil)
  }
}

/// A peer checker that answers as told and records that it was asked before anything was read.
final class FakePeers: PeerChecker, @unchecked Sendable {
  let allow: Bool
  let asked = Locked(0)
  init(_ allow: Bool) { self.allow = allow }
  func allows(fd: Int32) -> Bool { asked.with { $0 += 1 }; return allow }
}

/// A client of the control socket: connect, write one line, read until a newline or the close.
func controlClient(_ path: String, send line: String) -> String? {
  let fd = socket(AF_UNIX, SOCK_STREAM, 0)
  guard fd >= 0 else { return nil }
  defer { close(fd) }
  var on: Int32 = 1
  setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
  var tv = timeval(tv_sec: 3, tv_usec: 0)
  setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
  var addr = sockaddr_un()
  addr.sun_family = sa_family_t(AF_UNIX)
  let bytes = Array(path.utf8)
  withUnsafeMutableBytes(of: &addr.sun_path) { raw in
    for (i, b) in bytes.enumerated() { raw[i] = b }
    raw[bytes.count] = 0
  }
  let ok = withUnsafePointer(to: &addr) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
  }
  guard ok == 0 else { return nil }
  let out = Array((line + "\n").utf8)
  _ = out.withUnsafeBytes { write(fd, $0.baseAddress, $0.count) }
  var got = [UInt8]()
  var buf = [UInt8](repeating: 0, count: 512)
  while !got.contains(0x0A) {
    let n = read(fd, &buf, buf.count)
    if n <= 0 { break }
    got.append(contentsOf: buf[0..<n])
  }
  guard let nl = got.firstIndex(of: 0x0A) else { return nil }
  return String(decoding: got[..<nl], as: UTF8.self)
}

@Suite(.serialized) struct ControlPeerTests {
  func tempPath() -> String { "/tmp/gm-\(UUID().uuidString.prefix(8))/control.sock" }

  @Test func test_a_peer_that_is_not_the_browser_part_gets_nothing() throws {
    let sink = MemorySink()
    let peers = FakePeers(false)
    let path = tempPath()
    let actions = FakeActions()
    let server = ControlServer(path: path, checker: peers, dispatcher: ControlDispatcher(actions: actions, log: PartLog(sink: sink)),
                               log: PartLog(sink: sink))
    try server.start()
    defer { server.stop(); try? FileManager.default.removeItem(atPath: (path as NSString).deletingLastPathComponent) }
    #expect(controlClient(path, send: #"{"v":1,"id":1,"cmd":"forget"}"#) == nil)
    #expect(peers.asked.get == 1)
    #expect(sink.lines.get.contains("control_peer_refused"))
    #expect(actions.calls.get.isEmpty)  // nothing ran
  }

  @Test func test_the_browser_part_is_answered_and_the_folder_and_socket_are_private() throws {
    let sink = MemorySink()
    let path = tempPath()
    let server = ControlServer(path: path, checker: FakePeers(true),
                               dispatcher: ControlDispatcher(actions: FakeActions(), log: PartLog(sink: sink)), log: PartLog(sink: sink))
    try server.start()
    defer { server.stop(); try? FileManager.default.removeItem(atPath: (path as NSString).deletingLastPathComponent) }
    let answer = decode(controlClient(path, send: #"{"v":1,"id":1,"cmd":"status"}"#))
    #expect(answer?["ok"] == .bool(true))
    let dir = try FileManager.default.attributesOfItem(atPath: (path as NSString).deletingLastPathComponent)
    #expect((dir[.posixPermissions] as? NSNumber)?.intValue == 0o700)
    let sock = try FileManager.default.attributesOfItem(atPath: path)
    #expect((sock[.posixPermissions] as? NSNumber)?.intValue == 0o600)
  }

  @Test func test_the_browser_part_going_away_leaves_the_part_serving() throws {
    let sink = MemorySink()
    let path = tempPath()
    let actions = FakeActions()
    let server = ControlServer(path: path, checker: FakePeers(true),
                               dispatcher: ControlDispatcher(actions: actions, log: PartLog(sink: sink)), log: PartLog(sink: sink))
    try server.start()
    defer { server.stop(); try? FileManager.default.removeItem(atPath: (path as NSString).deletingLastPathComponent) }
    // The app connects, asks, and quits (its connection closes); then it starts again and asks.
    #expect(decode(controlClient(path, send: #"{"v":1,"id":1,"cmd":"status"}"#))?["ok"] == .bool(true))
    #expect(decode(controlClient(path, send: #"{"v":1,"id":2,"cmd":"status"}"#))?["id"] == .number(2))
    #expect(!actions.calls.get.contains("forget"))  // quitting the app forgets nothing
  }

  @Test func test_a_stale_socket_file_is_replaced_on_start() throws {
    let path = tempPath()
    try FileManager.default.createDirectory(atPath: (path as NSString).deletingLastPathComponent, withIntermediateDirectories: true)
    FileManager.default.createFile(atPath: path, contents: Data("stale".utf8))
    let sink = MemorySink()
    let server = ControlServer(path: path, checker: FakePeers(true),
                               dispatcher: ControlDispatcher(actions: FakeActions(), log: PartLog(sink: sink)), log: PartLog(sink: sink))
    try server.start()
    defer { server.stop(); try? FileManager.default.removeItem(atPath: (path as NSString).deletingLastPathComponent) }
    #expect(decode(controlClient(path, send: #"{"v":1,"id":1,"cmd":"status"}"#))?["ok"] == .bool(true))
  }
}

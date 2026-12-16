import Foundation
import Testing
@testable import MessagesKit

/// the three readers of the protocol can't drift. These fixtures are the device
/// protocol's own (`packages/device-protocol/fixtures/`), parsed by its TypeScript schemas too.
@Suite struct FramesTests {
  static let up = protocolFixtures.appendingPathComponent("1.0/up/imessage")

  func text(_ url: URL) throws -> String { try String(contentsOf: url, encoding: .utf8) }
  func decodeUp(_ name: String) throws -> UpFrame {
    try JSONDecoder().decode(UpFrame.self, from: Data(try text(Self.up.appendingPathComponent("\(name).json")).utf8))
  }

  @Test func test_every_up_fixture_of_the_texts_device_decodes_and_round_trips() throws {
    let names = try FileManager.default.contentsOfDirectory(atPath: Self.up.path).filter { $0.hasSuffix(".json") }
    #expect(names.count >= 7)
    for n in names {
      let f = try decodeUp(String(n.dropLast(5)))
      let again = try JSONDecoder().decode(UpFrame.self, from: Data(try FrameCodec.encode(f).utf8))
      #expect(f == again, "\(n)")
    }
  }

  @Test func test_the_hello_fixture_carries_protocol_manifest_and_tools() throws {
    guard case .hello(let p, let m, let tools) = try decodeUp("hello") else { return fail() }
    #expect(p == "1.0")
    #expect(m.platform == "macos")
    #expect(Set(m.capabilities.keys) == ["texts.read", "texts.send", "texts.watch"])
    #expect(m.capabilities.values.allSatisfy { $0.via == nil })
    #expect(tools.count == 1)
  }

  @Test func test_the_manifest_and_changed_fixtures_decode() throws {
    guard case .manifest(let m) = try decodeUp("manifest") else { return fail() }
    #expect(m.capabilities["texts.send"]?.paused == true)
    #expect(try decodeUp("changed") == .changed(count: 3))
  }

  @Test func test_rpc_fixtures_decode_both_ways() throws {
    let down = try #require(FrameCodec.decodeDown(try text(protocolFixtures.appendingPathComponent("1.0/down/rpc-request.json"))))
    #expect(down.callId == "0b6f6a54-2f4d-4f0e-8d54-6a1d7a6a3f10")
    #expect(down.message["method"] == .string("tools/call"))
    guard case .rpcAnswer(let id, let m) = try decodeUp("rpc-answer") else { return fail() }
    #expect(id == down.callId); #expect(m["id"] == .number(7))
    #expect(try decodeUp("rpc-failure-paused") == .rpcFailure(callId: down.callId, failure: .devicePaused))
    #expect(try decodeUp("rpc-failure-permission") == .rpcFailure(callId: down.callId, failure: .needsPermission(.fullDiskAccess)))
    #expect(try decodeUp("rpc-failure-not-sent") == .rpcFailure(callId: down.callId, failure: .notSent))
  }

  @Test func test_welcome_and_unknown_down_frames_are_ignored_never_a_close() throws {
    for p in ["1.0/down/welcome.json", "1.1/down/welcome.json", "1.2/down/welcome.json",
              "future/down/welcome-newer.json", "future/down/unknown-frame.json"] {
      #expect(FrameCodec.decodeDown(try text(protocolFixtures.appendingPathComponent(p))) == nil, "\(p)")
    }
    #expect(FrameCodec.decodeDown("not json") == nil)
  }

  @Test func test_every_control_fixture_reads_as_the_part_reads_it() throws {
    let dir = protocolFixtures.appendingPathComponent("control")
    let names = try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { $0.hasSuffix(".json") }
    #expect(names.count >= 6)
    for n in names where n.hasPrefix("request-") {
      // A fixture is pretty-printed; the part reads one line, so it is read compacted.
      let line = try compact(text(dir.appendingPathComponent(n)))
      #expect(ControlRequest.parse(line).request != nil, "\(n)")
    }
    for n in names where n.hasPrefix("answer-") {
      let v = try JSONDecoder().decode(JSONValue.self, from: Data(text(dir.appendingPathComponent(n)).utf8))
      #expect(v["v"] == .number(1) && v["ok"] != nil, "\(n)")
    }
  }
}

func compact(_ json: String) throws -> String {
  let v = try JSONDecoder().decode(JSONValue.self, from: Data(json.utf8))
  return String(decoding: try JSONEncoder().encode(v), as: UTF8.self)
}

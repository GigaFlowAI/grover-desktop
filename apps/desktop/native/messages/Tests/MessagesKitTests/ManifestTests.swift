import Foundation
import Testing
@testable import MessagesKit

// the part sends its own manifest: the three texts
// capabilities it runs, from its permission probe and Pause, with no `via`; checked against the
// device protocol's own fixture, which its TypeScript schema parses too. Edge cases:
// a permission revoked, a manifest that flaps (a change is a whole new manifest).
@Suite struct ManifestTests {
  func fixture() throws -> Manifest {
    let url = protocolFixtures.appendingPathComponent("1.0/up/imessage/manifest.json")
    guard case .manifest(let m) = try JSONDecoder().decode(UpFrame.self, from: Data(contentsOf: url)) else {
      throw CocoaError(.fileReadCorruptFile)
    }
    return m
  }

  @Test func test_the_parts_manifest_matches_the_protocol_fixture() throws {
    let m = PartManifest.build(identity: PartIdentity(version: "1.4.0", osVersion: "15.2"), permissions: granted, paused: true)
    #expect(m == (try fixture()))
  }

  @Test func test_exactly_the_three_texts_capabilities_with_their_one_permission_and_no_via() {
    let m = PartManifest.build(identity: identity, permissions: granted, paused: false)
    #expect(m.v == 1 && m.platform == "macos" && m.appVersion == "1.4.0")
    #expect(Set(m.capabilities.keys) == ["texts.read", "texts.send", "texts.watch"])
    #expect(m.capabilities["browser.tabs"] == nil)
    #expect(m.capabilities["texts.read"]?.permissions == ["full_disk_access": .granted])
    #expect(m.capabilities["texts.send"]?.permissions == ["automation_messages": .granted])
    #expect(m.capabilities["texts.watch"]?.permissions == ["full_disk_access": .granted])
    for c in m.capabilities.values { #expect(c.version == 1 && c.on && !c.paused && c.via == nil) }
    let text = (try? FrameCodec.encode(.manifest(m))) ?? ""
    #expect(!text.contains("via") && !text.contains("contacts"))
  }

  @Test func test_a_missing_or_unprobed_permission_is_said_as_it_is() {
    let m = PartManifest.build(identity: identity, permissions: [.fullDiskAccess: .missing], paused: false)
    #expect(m.capabilities["texts.read"]?.permissions == ["full_disk_access": .missing])
    // Never probed (the Automation prompt has not shown): unknown, which counts as not granted.
    #expect(m.capabilities["texts.send"]?.permissions == ["automation_messages": .unknown])
  }

  @Test func test_the_next_hello_after_a_revoke_says_so() async {
    let probe = FakeProbe(granted)
    let first = FakeSocket(), second = FakeSocket()
    let conn = PartConnection(
      tokens: TokenManager(http: StubHTTP([]), store: FakeStore(tokens()), log: PartLog(sink: MemorySink()), now: { T0 }),
      sockets: FakeSockets([.socket(first), .socket(second)]), clock: FakeClock(limit: 2),
      walker: PermissionWalker(probe: probe), core: NoCore(), identity: identity, log: PartLog(sink: MemorySink()))
    let run = Task { await conn.run() }
    _ = await waitUntil { first.sent.get.count == 1 }
    probe.states.with { $0[.fullDiskAccess] = .missing }
    first.end(code: 1006)
    _ = await waitUntil { second.sent.get.count == 1 }
    run.cancel()
    guard case .hello(_, let m, _)? = second.frames.first else { return fail("no hello") }
    #expect(m.capabilities["texts.read"]?.permissions["full_disk_access"] == .missing)
  }
}

import Foundation
import Testing
@testable import MessagesKit

// how the core is started, restarted and guarded.
@Suite struct CoreCommandTests {
  @Test func test_the_exact_argv_and_an_empty_environment() {
    let contents = URL(fileURLWithPath: "/Applications/Grover.app/Contents/Library/LoginItems/Grover.app/Contents")
    let cmd = CoreCommand.inBundle(contents: contents)
    #expect(cmd.executable.path == contents.path + "/MacOS/node")
    #expect(cmd.arguments == ["--disable-sigusr1", contents.path + "/Resources/core.js"])
    #expect(cmd.environment == [:])
    // No inspector, no NODE_OPTIONS, never this Mac's own Node.
    for a in cmd.arguments { #expect(!a.hasPrefix("--inspect") && !a.contains("NODE_OPTIONS")) }
    #expect(!cmd.executable.path.hasPrefix("/usr/") && !cmd.executable.path.hasPrefix("/opt/"))
  }

  @Test func test_the_launcher_passes_the_command_unchanged() throws {
    let src = try String(contentsOf: packageRoot.appendingPathComponent("Sources/Grover/NodeCore.swift"), encoding: .utf8)
    #expect(src.contains("process.environment = cmd.environment"))
    #expect(src.contains("process.arguments = cmd.arguments"))
    #expect(!src.contains("ProcessInfo.processInfo.environment"))
  }
}

func lines(_ ch: FakeChannel) -> [JSONValue] {
  ch.written.get.compactMap { try? JSONDecoder().decode(JSONValue.self, from: Data($0.utf8)) }
}

@Suite struct CoreManifestTests {
  let m = PartManifest.build(identity: identity, permissions: granted, paused: false)

  @Test func test_the_manifest_goes_to_a_running_core_and_first_to_each_new_one() async {
    let first = FakeChannel(reply: answering())
    let second = FakeChannel(reply: answering())
    let launcher = FakeLauncher { n in n == 0 ? first : second }
    let c = ProcessCore(launcher: launcher, clock: GateClock(), timeout: 20, log: PartLog(sink: MemorySink()))
    await c.setManifest(m)  // no core yet: held
    _ = await c.handle(rpc(1))
    #expect(lines(first).first?["kind"] == .string("manifest"))
    #expect(lines(first).first?["manifest"]?["capabilities"]?["texts.read"] != nil)
    var paused = m
    paused.capabilities["texts.read"]?.paused = true
    await c.setManifest(paused)
    #expect(lines(first).last?["manifest"]?["capabilities"]?["texts.read"]?["paused"] == .bool(true))
    await c.stop()
    _ = await c.handle(rpc(2))
    #expect(lines(second).first?["kind"] == .string("manifest"))
  }

  @Test func test_a_reply_marked_resend_is_refused_and_ran_nothing() async {
    let ch = FakeChannel(reply: { line in
      guard let v = try? JSONDecoder().decode(JSONValue.self, from: Data(line.utf8)), case .number(let s)? = v["seq"],
        v["kind"] != .string("manifest") else { return [] }
      return [#"{"seq":\#(Int(s)),"failure":{"code":"device_paused"},"resend":true}"#]
    })
    let c = ProcessCore(launcher: FakeLauncher { _ in ch }, clock: GateClock(), timeout: 20, log: PartLog(sink: MemorySink()))
    #expect(await c.handle(rpc(1)) == .refused(.failure(.devicePaused)))
    // A refused send was never handed to Messages: a failure, never `unknown`.
    #expect(await c.send(sendRequest(2)) == .refused(.failure(.devicePaused)))
  }

  @Test func test_a_core_that_exits_is_started_again_with_backoff_until_stopped() async {
    let first = FakeChannel(reply: answering())
    let second = FakeChannel(reply: answering())
    let launcher = FakeLauncher { n in n == 0 ? first : (n == 1 ? second : nil) }
    let clock = FakeClock()
    let sink = MemorySink()
    let c = ProcessCore(launcher: launcher, clock: clock, timeout: 20, log: PartLog(sink: sink))
    _ = await c.handle(rpc(1))
    first.exit()
    #expect(await waitUntil { launcher.channels.get.count == 2 })
    #expect(clock.sleeps.get.contains(1))
    #expect(await waitUntil { sink.lines.get.contains("core_restarted") })
    // Stopped (forget): an exit is not restarted.
    await c.stop()
    #expect(second.terminated.get)
    try? await Task.sleep(nanoseconds: 50_000_000)
    #expect(launcher.channels.get.count == 2)
  }

  @Test func test_a_refused_call_answers_grover_and_sends_a_fresh_manifest() async {
    struct Refusing: CoreBridge {
      func tools() async -> [JSONValue] { [] }
      func handle(_ r: JSONValue) async -> CoreOutcome { .refused(.failure(.needsPermission(.fullDiskAccess))) }
    }
    let probe = FakeProbe(granted)
    let s = FakeSocket()
    let conn = connection(s, probe: probe, core: Refusing())
    let run = Task { await conn.run() }
    _ = await waitUntil { s.sent.get.count == 1 }
    probe.states.with { $0[.fullDiskAccess] = .missing }
    s.push(sampleRequest)
    _ = await waitUntil { s.sent.get.count == 3 }
    run.cancel()
    let frames = s.frames
    #expect(frames.contains(.rpcFailure(callId: "0b6f6a54-2f4d-4f0e-8d54-6a1d7a6a3f10", failure: .needsPermission(.fullDiskAccess))))
    let manifests = frames.compactMap { f -> Manifest? in if case .manifest(let m) = f { return m } else { return nil } }
    #expect(manifests.last?.capabilities["texts.read"]?.permissions["full_disk_access"] == .missing)
  }
}

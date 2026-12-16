import Foundation
import Testing
@testable import MessagesKit

// what the commands do to the part.

final class FakePause: PauseStore, @unchecked Sendable {
  let on = Locked(false)
  func load() -> Bool { on.get }
  func save(_ v: Bool) { on.with { $0 = v } }
}
final class FakeExiter: Exiter, @unchecked Sendable {
  let exited = Locked(false)
  func exit() async { exited.with { $0 = true } }
}
final class FakeAutomation: AutomationCheck, @unchecked Sendable {
  let asked = Locked(0)
  func ask() async { asked.with { $0 += 1 } }
}
final class FakeWindow: ExclusionsWindow, @unchecked Sendable {
  let shown = Locked<[[ChatChoice]?]>([])
  func show(_ chats: [ChatChoice]?) async { shown.with { $0.append(chats) } }
}
final class StopSpy: CoreBridge, @unchecked Sendable {
  let stops = Locked(0)
  func tools() async -> [JSONValue] { [] }
  func handle(_ r: JSONValue) async -> CoreOutcome { .noReply }
  func stop() async { stops.with { $0 += 1 } }
}

struct PartRig {
  let store: FakeStore
  let memory = FakeMemory()
  let pause = FakePause()
  let exiter = FakeExiter()
  let automation = FakeAutomation()
  let window = FakeWindow()
  let core = StopSpy()
  let socket = FakeSocket()
  let controller: PartController

  init(store: FakeStore = FakeStore(), http: StubHTTP = StubHTTP([])) {
    self.store = store
    let log = PartLog(sink: MemorySink())
    let pairing = PartPairing(host: "app.example.test", http: http, store: store, confirm: FakeConfirm(true), memory: memory,
                              device: device, log: log, random: { Array(0..<32) })
    controller = PartController(.init(
      store: store, tokens: TokenManager(http: http, store: store, log: log, now: { T0 }),
      sockets: FakeSockets([.socket(socket)]), clock: FakeClock(limit: 1), walker: PermissionWalker(probe: FakeProbe(granted)),
      core: core, chats: { [ChatChoice(id: "c1", name: "Ana", excluded: false)] }, identity: identity, pairing: pairing,
      pause: pause, exiter: exiter, automation: automation, exclusions: window, log: log))
  }
}

@Suite struct PartControllerTests {
  @Test func test_unpaired_until_pair_then_connected_as_the_child_device() async {
    let http = StubHTTP([(200, preview), (200, tokenJSON(access: "grv_dt_m", refresh: "r", expires: "2099-01-01T00:00:00Z", deviceId: "devM"))])
    let rig = PartRig(http: http)
    #expect(await rig.controller.status().state == .unpaired)
    #expect(await rig.controller.pair(code: "ABCDEFGH") == .pairNotBegun)
    _ = await rig.controller.pairBegin()
    #expect(await rig.controller.pair(code: "ABCDEFGH") == nil)
    #expect(await waitUntil { rig.socket.sent.get.count == 1 })
    try? await Task.sleep(nanoseconds: 50_000_000)
    #expect(await rig.controller.status().state == .connected)
  }

  @Test func test_forget_stops_the_core_and_clears_tokens_but_keeps_the_last_person() async {
    let rig = PartRig(store: FakeStore(tokens()))
    rig.memory.remember(ana)
    await rig.controller.start()
    #expect(await waitUntil { rig.socket.sent.get.count == 1 })
    await rig.controller.forget()
    #expect(rig.core.stops.get == 1)
    #expect((try? rig.store.load()) ?? nil == nil)
    #expect(rig.memory.last() == ana)
    #expect(await rig.controller.status().state == .unpaired)
  }

  @Test func test_pause_is_kept_and_sent() async {
    let rig = PartRig(store: FakeStore(tokens()))
    await rig.controller.start()
    #expect(await waitUntil { rig.socket.sent.get.count == 1 })
    await rig.controller.setPaused(true)
    #expect(rig.pause.on.get)
    #expect(await rig.controller.status().paused)
    #expect(await waitUntil { rig.socket.sent.get.count == 2 })
    guard case .manifest(let m)? = rig.socket.frames.last else { return fail("no manifest") }
    #expect(m.capabilities["texts.read"]?.paused == true)
  }

  @Test func test_show_exclusions_check_automation_and_restart() async {
    let rig = PartRig()
    await rig.controller.showExclusions()
    #expect(rig.window.shown.get.first??.first?.name == "Ana")  // shown in the part, never answered
    await rig.controller.checkAutomation()
    #expect(rig.automation.asked.get == 1)
    await rig.controller.restart()
    #expect(rig.exiter.exited.get && rig.core.stops.get == 1)
  }
}

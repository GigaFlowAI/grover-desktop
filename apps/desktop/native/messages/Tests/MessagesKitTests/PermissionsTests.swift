import Foundation
import Testing
@testable import MessagesKit

@Suite struct PermissionsTests {
  @Test func test_walks_one_permission_at_a_time_in_order() {
    var s: [PermissionKind: PermissionState] = [.fullDiskAccess: .missing, .automationMessages: .missing]
    #expect(PermissionWalker.next(s) == .fullDiskAccess)
    s[.fullDiskAccess] = .granted
    #expect(PermissionWalker.next(s) == .automationMessages)
    s[.automationMessages] = .unknown  // not asked yet is not granted
    #expect(PermissionWalker.next(s) == .automationMessages)
    s[.automationMessages] = .granted
    #expect(PermissionWalker.next(s) == nil)
  }

  @Test func test_snapshot_rechecks_the_probe_every_time_and_never_asks_for_contacts() async {
    let probe = FakeProbe(granted)
    let walker = PermissionWalker(probe: probe)
    var snap = await walker.snapshot()
    #expect(snap[.fullDiskAccess] == .granted)
    #expect(Set(snap.keys) == [.fullDiskAccess, .automationMessages])
    probe.states.with { $0[.fullDiskAccess] = .missing }
    snap = await walker.snapshot()
    #expect(snap[.fullDiskAccess] == .missing)
  }
}

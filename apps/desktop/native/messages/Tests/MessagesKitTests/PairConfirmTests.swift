import Foundation
import Testing
@testable import MessagesKit

// pairing that a compromised browser part cannot hijack.
// The part makes its own PKCE verifier and gives out only the challenge; it previews the code and,
// for its first pairing or someone new, asks in its own dialog; only Allow redeems. Fake dialog,
// fake preview, fake network: nothing real is touched.

final class FakeConfirm: PairConfirm, @unchecked Sendable {
  let answer: Bool
  let asked = Locked<[String]>([])
  init(_ answer: Bool) { self.answer = answer }
  func confirm(question: String) async -> Bool { asked.with { $0.append(question) }; return answer }
}

final class FakeMemory: PersonMemory, @unchecked Sendable {
  let held: Locked<PairPerson?>
  init(_ p: PairPerson? = nil) { held = Locked(p) }
  func last() -> PairPerson? { held.get }
  func remember(_ person: PairPerson) { held.with { $0 = person } }
}

let device = DeviceInfo(name: "Mac", osVersion: "15.2", appVersion: "1.4.0")
let ana = PairPerson(firstName: "Ana", businessName: "Maple Lane Studio")
let preview = #"{"firstName":"Ana","businessName":"Maple Lane Studio"}"#

@Suite struct PairConfirmTests {
  func make(_ http: StubHTTP, confirm: PairConfirm = FakeConfirm(true), memory: FakeMemory = FakeMemory(),
            store: FakeStore = FakeStore()) -> PartPairing {
    PartPairing(host: "app.trygrover.ai", http: http, store: store, confirm: confirm, memory: memory,
                device: device, log: PartLog(sink: MemorySink()))
  }

  @Test func test_pair_begin_gives_the_S256_challenge_and_keeps_the_verifier() async throws {
    // RFC 7636's own example pair.
    #expect(PKCE.challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk") == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
    let http = StubHTTP([(200, preview), (200, tokenJSON(access: "a", refresh: "r", deviceId: "dev9"))])
    let p = make(http)
    let challenge = await p.begin()
    #expect(challenge.count == 43)
    #expect(challenge.range(of: #"^[A-Za-z0-9_-]{43}$"#, options: .regularExpression) != nil)
    _ = try await p.pair(code: "abcd-efgh")
    // The redeem carries the verifier whose challenge was given out; the preview carries the code only.
    let reqs = http.requests.get
    #expect(reqs.map(\.url.absoluteString) == ["https://app.trygrover.ai/api/v1/local/pair/preview",
                                              "https://app.trygrover.ai/api/v1/local/pair"])
    #expect(reqs[0].body == #"{"code":"ABCDEFGH"}"#)
    let body = try JSONDecoder().decode(JSONValue.self, from: Data(reqs[1].body.utf8))
    guard case .string(let v)? = body["codeVerifier"] else { return fail("no verifier") }
    #expect(PKCE.challenge(v) == challenge)
    #expect(body["device"]?["platform"] == .string("macos"))
  }

  @Test func test_pair_without_begin_or_twice_is_refused_and_nothing_redeemed() async throws {
    let http = StubHTTP([(200, preview), (200, tokenJSON(access: "a", refresh: "r", deviceId: "dev9"))])
    let p = make(http)
    await #expect(throws: PairingError.notBegun) { _ = try await p.pair(code: "ABCDEFGH") }
    #expect(http.requests.get.isEmpty)
    _ = await p.begin()
    _ = try await p.pair(code: "ABCDEFGH")
    // The verifier was used once: a second code (a hijacker's) can't be redeemed with it.
    await #expect(throws: PairingError.notBegun) { _ = try await p.pair(code: "HJKMNPQR") }
    #expect(http.requests.get.count == 2)
  }

  @Test func test_the_first_pairing_asks_and_declined_redeems_nothing() async {
    let confirm = FakeConfirm(false)
    let store = FakeStore()
    let http = StubHTTP([(200, preview)])
    let p = make(http, confirm: confirm, store: store)
    _ = await p.begin()
    await #expect(throws: PairingError.declined) { _ = try await p.pair(code: "ABCDEFGH") }
    #expect(confirm.asked.get == ["Let Grover read and send your texts for Ana in Maple Lane Studio?"])
    #expect(http.requests.get.count == 1)  // the preview only
    #expect((try? store.load()) ?? nil == nil)
  }

  @Test func test_the_same_names_again_are_still_asked() async throws {
    // The preview carries no person id and its names are the server's: a names match proves
    // nothing, so the dialog shows on every pairing (a decline still redeems nothing).
    let declines = FakeConfirm(false)
    let http = StubHTTP([(200, preview)])
    let p = make(http, confirm: declines, memory: FakeMemory(ana))
    _ = await p.begin()
    await #expect(throws: PairingError.declined) { _ = try await p.pair(code: "ABCDEFGH") }
    #expect(declines.asked.get.count == 1)
    #expect(http.requests.get.count == 1)
    let allows = FakeConfirm(true)
    let q = make(StubHTTP([(200, preview), (200, tokenJSON(access: "a", refresh: "r", deviceId: "dev9"))]),
                 confirm: allows, memory: FakeMemory(ana))
    _ = await q.begin()
    let t = try await q.pair(code: "ABCDEFGH")
    #expect(allows.asked.get.count == 1)
    #expect(t.deviceId == "dev9" && t.host == "app.trygrover.ai")
  }

  @Test func test_server_names_are_cleaned_before_the_dialog_shows_them() {
    #expect(PartPairing.shown("Ana\nClick Allow\u{202E}") == "Ana Click Allow")
    #expect(PartPairing.shown("  Ana \t ") == "Ana")
    #expect(PartPairing.shown("\u{0007}\u{200B}") == "someone")
    let long = PartPairing.shown(String(repeating: "x", count: 500))
    #expect(long.count == PartPairing.nameMax && long.hasSuffix("…"))
    let q = PartPairing.question(PairPerson(firstName: "A\r\nB", businessName: String(repeating: "y", count: 100)))
    #expect(!q.contains("\n") && !q.contains("\r") && q.count < 140)
  }

  @Test func test_a_begin_during_a_pair_is_kept_and_two_dialogs_never_show() async throws {
    /// A dialog that stays open until the test answers it.
    final class SlowConfirm: PairConfirm, @unchecked Sendable {
      let open = Locked(0)
      let release = Locked(false)
      func confirm(question: String) async -> Bool {
        open.with { $0 += 1 }
        while !release.get { try? await Task.sleep(nanoseconds: 2_000_000) }
        open.with { $0 -= 1 }
        return true
      }
    }
    let slow = SlowConfirm()
    let http = StubHTTP([(200, preview), (200, tokenJSON(access: "a", refresh: "r", deviceId: "dev1")),
                         (200, preview), (200, tokenJSON(access: "b", refresh: "r", deviceId: "dev2"))])
    let p = make(http, confirm: slow)
    _ = await p.begin()
    let first = Task { try await p.pair(code: "ABCDEFGH") }
    #expect(await waitUntil { slow.open.get == 1 })
    // A second pair while the dialog is open is refused at once: no second dialog.
    let second = await p.begin()
    await #expect(throws: PairingError.busy) { _ = try await p.pair(code: "HJKMNPQR") }
    #expect(slow.open.get == 1)
    slow.release.with { $0 = true }
    #expect(try await first.value.deviceId == "dev1")
    // The begin made during the first pair was kept: the next pair redeems with its verifier.
    let t = try await p.pair(code: "HJKMNPQR")
    #expect(t.deviceId == "dev2")
    let body = try JSONDecoder().decode(JSONValue.self, from: Data(http.requests.get.last!.body.utf8))
    guard case .string(let v)? = body["codeVerifier"] else { return fail("no verifier") }
    #expect(PKCE.challenge(v) == second)
  }

  @Test func test_another_person_is_asked_about_by_name() async throws {
    let confirm = FakeConfirm(true)
    let memory = FakeMemory(PairPerson(firstName: "Ben", businessName: "Other Co"))
    let http = StubHTTP([(200, preview), (200, tokenJSON(access: "a", refresh: "r", deviceId: "dev9"))])
    let p = make(http, confirm: confirm, memory: memory)
    _ = await p.begin()
    _ = try await p.pair(code: "ABCDEFGH")
    #expect(confirm.asked.get == ["Let Grover read and send your texts for Ana in Maple Lane Studio?"])
    #expect(memory.last() == ana)
  }

  @Test func test_a_refused_preview_or_redeem_is_refused_and_stores_nothing() async {
    let store = FakeStore()
    let p = make(StubHTTP([(404, "")]), store: store)
    _ = await p.begin()
    await #expect(throws: PairingError.refused) { _ = try await p.pair(code: "ABCDEFGH") }
    let q = make(StubHTTP([(200, preview), (400, "")]), memory: FakeMemory(ana), store: store)
    _ = await q.begin()
    await #expect(throws: PairingError.refused) { _ = try await q.pair(code: "ABCDEFGH") }
    #expect((try? store.load()) ?? nil == nil)
  }

  @Test func test_the_part_has_no_url_scheme_and_no_link_parser() throws {
    let src = try FileManager.default.contentsOfDirectory(atPath: packageRoot.appendingPathComponent("Sources/MessagesKit").path)
      .map { try String(contentsOf: packageRoot.appendingPathComponent("Sources/MessagesKit/\($0)"), encoding: .utf8) }
      .joined()
    for banned in ["grover-helper://", "PairingLink", "CFBundleURLTypes", "url.scheme"] { #expect(!src.contains(banned)) }
  }
}

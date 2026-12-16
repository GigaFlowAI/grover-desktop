import Foundation
import Testing
@testable import MessagesKit

// the part's logs hold codes only: ids, timings and codes, never a
// message, handle, name, code, verifier or token.
@Suite struct LogCodesTests {
  @Test func test_every_log_line_is_a_code_and_at_most_a_number() {
    let sink = MemorySink()
    let log = PartLog(sink: sink)
    for c in LogCode.allCases { log.log(c); log.log(c, 401) }
    for line in sink.lines.get {
      #expect(line.range(of: #"^[a-z_]+( [0-9]+)?$"#, options: .regularExpression) != nil)
    }
  }

  @Test func test_a_pairing_logs_no_code_token_verifier_or_name() async throws {
    let sink = MemorySink()
    let log = PartLog(sink: sink)
    let http = StubHTTP([
      (200, #"{"firstName":"Ana","businessName":"Maple Lane Studio"}"#),
      (200, tokenJSON(access: "grv_dt_SECRET", refresh: "grv_drt_SECRET", deviceId: "dev1")),
    ])
    let pairing = PartPairing(host: "app.example.test", http: http, store: FakeStore(), confirm: FakeConfirm(true),
                              memory: FakeMemory(), device: device, log: log, random: { Array(repeating: 7, count: 32) })
    let challenge = await pairing.begin()
    _ = try await pairing.pair(code: "ABCDEFGH")
    let all = sink.lines.get.joined(separator: "\n")
    let verifier = PKCE.verifier(random: Array(repeating: 7, count: 32))
    for secret in ["ABCDEFGH", "SECRET", verifier, challenge, "Ana", "Maple Lane", "app.example.test"] {
      #expect(!all.contains(secret))
    }
  }

  @Test func test_the_log_api_has_no_string_entry_point() throws {
    let src = try String(contentsOf: packageRoot.appendingPathComponent("Sources/MessagesKit/LogCodes.swift"), encoding: .utf8)
    #expect(src.contains("public func log(_ code: LogCode, _ detail: Int? = nil)"))
    #expect(src.components(separatedBy: "func log(").count == 2)  // exactly one
    #expect(!src.contains("func log(_ message: String"))
  }

  @Test func test_no_source_logs_through_print_or_os_log() throws {
    for dir in ["Sources/MessagesKit", "Sources/Grover"] {
      let d = packageRoot.appendingPathComponent(dir)
      for f in try FileManager.default.contentsOfDirectory(atPath: d.path) {
        let src = try String(contentsOf: d.appendingPathComponent(f), encoding: .utf8)
        for banned in ["print(", "NSLog(", "os_log(", "Logger("] { #expect(!src.contains(banned), "\(f): \(banned)") }
      }
    }
  }
}

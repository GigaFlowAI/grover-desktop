import Foundation
import Testing
@testable import MessagesKit

// the host is fixed at build. A release
// build talks only to app.trygrover.ai, whatever its Info.plist says; a dev build only to a
// Grover on this Mac. Nothing reads a host from a link, the environment or a setting.
@Suite struct HostPolicyTests {
  static let devHosts = ["localhost:3000", "app.localhost:3000", "127.0.0.1:3000", "LOCALHOST:4000", "x.localhost"]

  @Test func test_a_release_build_talks_only_to_grover() {
    let named: [String?] = ["app.trygrover.ai", "localhost:3000", "app.localhost:3000", "127.0.0.1", "evil.example",
                            "app.trygrover.ai.evil.com", "", nil]
    for n in named { #expect(HostPolicy.host(for: .release, groverHost: n) == "app.trygrover.ai") }
  }

  @Test func test_a_dev_build_talks_only_to_a_grover_on_this_mac() {
    for h in Self.devHosts { #expect(HostPolicy.host(for: .dev, groverHost: h) == h, "dev refused \(h)") }
    for h in ["app.trygrover.ai", "evil.example", "localhost.evil.com", "localhost.evil.com:3000", "localhost/x", "", nil] as [String?] {
      #expect(HostPolicy.host(for: .dev, groverHost: h) == nil, "dev accepted \(h ?? "nil")")
    }
  }

  @Test func test_a_build_without_the_dev_flag_is_a_release_build() throws {
    // `swift test` and the release build pass no GROVER_DEV; the package itself never defines it.
    #expect(PartBuild.current == .release)
    let manifest = try String(contentsOf: packageRoot.appendingPathComponent("Package.swift"), encoding: .utf8)
    #expect(!manifest.contains("GROVER_DEV"))
  }

  @Test func test_no_source_reads_a_host_from_the_environment_or_a_setting() throws {
    for dir in ["Sources/MessagesKit", "Sources/Grover"] {
      let d = packageRoot.appendingPathComponent(dir)
      for f in try FileManager.default.contentsOfDirectory(atPath: d.path) {
        let src = try String(contentsOf: d.appendingPathComponent(f), encoding: .utf8)
        #expect(!src.contains("processInfo.environment"), "\(f)")
        #expect(!src.contains("UserDefaults.standard.string(forKey: \"host"), "\(f)")
      }
    }
  }

  @Test func test_hosts_on_this_mac_are_spoken_to_over_http_and_grover_over_https() {
    #expect(isLocalHost("app.localhost:3000"))
    #expect(isLocalHost("APP.LOCALHOST"))
    #expect(!isLocalHost(".localhost"))
    #expect(!isLocalHost("localhost.evil.com"))
    #expect(!isLocalHost("evillocalhost"))
    #expect(baseURL(host: "app.localhost:3000")?.absoluteString == "http://app.localhost:3000/api/v1/local")
    #expect(baseURL(host: "app.trygrover.ai")?.absoluteString == "https://app.trygrover.ai/api/v1/local")
  }
}

// the part's tokens live in its own Keychain item.
@Suite struct KeychainTests {
  @Test func test_the_part_keeps_its_own_keychain_item_and_dev_another() {
    #expect(HostPolicy.keychainService(.release) == "ai.trygrover.desktop.messages")
    #expect(HostPolicy.keychainService(.dev) == "ai.trygrover.desktop.dev.messages")
    for b in [PartBuild.release, .dev] { #expect(!HostPolicy.keychainService(b).hasPrefix("ai.trygrover.helper")) }
  }

  @Test func test_dev_and_release_keep_separate_folders_and_sockets() {
    #expect(HostPolicy.supportFolder(.release) == "Grover")
    #expect(HostPolicy.supportFolder(.dev) == "Grover (Dev)")
    #expect(controlSocketPath(.release) == "Library/Application Support/Grover/messages/control.sock")
    #expect(controlSocketPath(.dev) == "Library/Application Support/Grover (Dev)/messages/control.sock")
  }

  @Test func test_the_keychain_store_uses_that_service() throws {
    let src = try String(contentsOf: packageRoot.appendingPathComponent("Sources/Grover/Keychain.swift"), encoding: .utf8)
    #expect(src.contains("HostPolicy.keychainService(PartBuild.current)"))
    #expect(src.contains("kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly"))
  }
}

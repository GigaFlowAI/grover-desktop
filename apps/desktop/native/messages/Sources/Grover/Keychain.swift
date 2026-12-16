import Foundation
import MessagesKit
import Security

/// the part's tokens live in its own login-Keychain item
/// (`HostPolicy.keychainService`: the release and dev builds keep separate items), this device
/// only (never synced, never a file or a log), readable after first unlock so the login item can
/// reconnect at boot.
struct KeychainTokenStore: TokenStore {
  private let service = HostPolicy.keychainService(PartBuild.current)
  private let account = "device-tokens"

  private var base: [String: Any] {
    [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
  }

  func load() throws -> DeviceTokens? {
    var q = base
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    var out: CFTypeRef?
    let s = SecItemCopyMatching(q as CFDictionary, &out)
    if s == errSecItemNotFound { return nil }
    guard s == errSecSuccess, let data = out as? Data else { throw KeychainError.status(s) }
    let dec = JSONDecoder()
    dec.dateDecodingStrategy = .iso8601
    return try dec.decode(DeviceTokens.self, from: data)
  }

  func save(_ tokens: DeviceTokens) throws {
    let enc = JSONEncoder()
    enc.dateEncodingStrategy = .iso8601
    let data = try enc.encode(tokens)
    let update = SecItemUpdate(base as CFDictionary, [kSecValueData as String: data] as CFDictionary)
    if update == errSecSuccess { return }
    var add = base
    add[kSecValueData as String] = data
    add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let s = SecItemAdd(add as CFDictionary, nil)
    guard s == errSecSuccess else { throw KeychainError.status(s) }
  }

  func clear() throws {
    let s = SecItemDelete(base as CFDictionary)
    guard s == errSecSuccess || s == errSecItemNotFound else { throw KeychainError.status(s) }
  }
}

enum KeychainError: Error { case status(OSStatus) }

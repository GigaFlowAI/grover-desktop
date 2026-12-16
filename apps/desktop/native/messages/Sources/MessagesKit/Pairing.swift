import CryptoKit
import Foundation

// pairing that a compromised
// browser part cannot hijack. The part has no URL scheme; it pairs only through the control
// socket's `pair_begin` and `pair`. It makes the PKCE verifier itself and gives the browser part
// only the challenge, so only the part can redeem the code the browser part asks for with the
// host's token. Before redeeming, it previews the code and, on its first pairing or for a person
// other than the one it last served, asks in its own native dialog; only Allow redeems. The host
// is the build's (`HostPolicy`), never a link's. Tokens live only in a `TokenStore` (its own
// Keychain item), never a file or a log.

public enum PairingCode {
  static let alphabet = Set("ABCDEFGHJKMNPQRSTUVWXYZ23456789")
  /// The code as people type it (any case, spaces, dashes) is the code it is; nil if it isn't one.
  public static func normalize(_ raw: String) -> String? {
    let s = raw.uppercased().filter { !$0.isWhitespace && $0 != "-" }
    return s.count == 8 && s.allSatisfy(alphabet.contains) ? s : nil
  }
}

/// PKCE S256 (RFC 7636): a verifier of 32 random bytes, base64url, and its challenge.
public enum PKCE {
  public static func verifier(random: [UInt8]) -> String { base64url(Data(random)) }
  public static func challenge(_ verifier: String) -> String {
    base64url(Data(SHA256.hash(data: Data(verifier.utf8))))
  }
  static func base64url(_ d: Data) -> String {
    d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }
  /// 32 bytes from the system's secure generator.
  public static func randomBytes() -> [UInt8] {
    var g = SystemRandomNumberGenerator()
    return (0..<32).map { _ in UInt8.random(in: .min ... .max, using: &g) }
  }
}

public struct DeviceTokens: Codable, Equatable, Sendable {
  public var host: String
  public var deviceId: String
  public var accessToken: String
  public var accessExpiresAt: Date
  public var refreshToken: String
}

public protocol TokenStore: Sendable {
  func load() throws -> DeviceTokens?
  func save(_ tokens: DeviceTokens) throws
  func clear() throws
}

public protocol HTTPTransport: Sendable {
  /// POST JSON; returns the status and the body.
  func post(_ url: URL, json: Data) async throws -> (status: Int, body: Data)
}

/// What the part says of itself when it pairs (`deviceInfoSchema`; decides nothing).
public struct DeviceInfo: Sendable {
  public let name: String, osVersion: String, appVersion: String
  public init(name: String, osVersion: String, appVersion: String) {
    self.name = name; self.osVersion = osVersion; self.appVersion = appVersion
  }
}

public enum PairingError: Error, Equatable {
  /// One answer for every refusal (used, expired, unknown or wrong verifier); nothing stored.
  case refused
  case network
  /// The person chose Don't Allow.
  case declined
  /// `pair` without `pair_begin`, or after its verifier was used once.
  case notBegun
  /// Another `pair` is in flight (its dialog may be showing).
  case busy
}

/// Exact match on the host (ignoring the port): `localhost.evil.com` is not local.
public func isLocalHost(_ host: String) -> Bool {
  let name = (host.split(separator: ":").first.map(String.init) ?? host).lowercased()
  return name == "localhost" || name == "127.0.0.1"
    || (name.hasSuffix(".localhost") && name.count > ".localhost".count)
}

public func baseURL(host: String) -> URL? {
  let local = isLocalHost(host)
  return URL(string: "\(local ? "http" : "https")://\(host)/api/v1/local")
}

/// Whose code it is (`pairPreviewAnswerSchema`): names only.
public struct PairPerson: Codable, Equatable, Sendable {
  public let firstName: String
  public let businessName: String
  public init(firstName: String, businessName: String) { self.firstName = firstName; self.businessName = businessName }
}

/// The part's own native dialog (an `NSAlert` in the launcher; a fake in tests).
public protocol PairConfirm: Sendable {
  /// True only for Allow.
  func confirm(question: String) async -> Bool
}

/// The last person the part served, kept across `forget` (so re-pairing them needs no dialog).
public protocol PersonMemory: Sendable {
  func last() -> PairPerson?
  func remember(_ person: PairPerson)
}

private struct RedeemBody: Encodable {
  struct Device: Encodable { let name, platform, osVersion, helperVersion: String }
  let code, codeVerifier: String
  let device: Device
}
private struct Answer: Decodable {
  let deviceId: String?
  let accessToken: String
  let accessExpiresAt: String
  let refreshToken: String
}

public actor PartPairing {
  private let host: String
  private let http: HTTPTransport
  private let store: TokenStore
  private let confirm: PairConfirm
  private let memory: PersonMemory
  private let device: DeviceInfo
  private let log: PartLog
  private let random: @Sendable () -> [UInt8]
  /// The one verifier, in memory only; used once.
  private var verifier: String?

  public init(host: String, http: HTTPTransport, store: TokenStore, confirm: PairConfirm, memory: PersonMemory,
              device: DeviceInfo, log: PartLog, random: @escaping @Sendable () -> [UInt8] = PKCE.randomBytes) {
    self.host = host; self.http = http; self.store = store; self.confirm = confirm; self.memory = memory
    self.device = device; self.log = log; self.random = random
  }

  /// The longest a server-supplied name is shown in the dialog.
  public static let nameMax = 40

  /// A server-supplied name as the dialog may show it: no control or format characters (newlines,
  /// bidi overrides), whitespace collapsed, at most `nameMax` characters. The server chooses these
  /// words, so they are never shown raw.
  public static func shown(_ raw: String) -> String {
    let kept = raw.unicodeScalars.map { s -> Character in
      switch s.properties.generalCategory {
      case .control, .format, .lineSeparator, .paragraphSeparator: return " "
      default: return Character(s)
      }
    }
    let words = String(kept).split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    let cut = words.count > nameMax ? String(words.prefix(nameMax - 1)).trimmingCharacters(in: .whitespaces) + "…" : words
    return cut.isEmpty ? "someone" : cut
  }

  /// The words of the part's own dialog, with the names cleaned (`shown`).
  public static func question(_ p: PairPerson) -> String {
    "Let Grover read and send your texts for \(shown(p.firstName)) in \(shown(p.businessName))?"
  }

  /// `pair_begin`: a fresh verifier, kept here; only its challenge leaves. A `begin` while a pair
  /// is in flight is kept for the next `pair` (the in-flight one already took its own verifier).
  public func begin() -> String {
    let v = PKCE.verifier(random: random())
    verifier = v
    log.log(.pairBegun)
    return PKCE.challenge(v)
  }

  /// True while a `pair` is between its preview and its redeem: a second one is refused, so two
  /// dialogs never show at once.
  private var inFlight = false

  /// `pair { code }`: preview, confirm, then redeem with the verifier.
  public func pair(code raw: String) async throws -> DeviceTokens {
    guard !inFlight else { throw PairingError.busy }
    guard let v = verifier else { throw PairingError.notBegun }
    guard let code = PairingCode.normalize(raw), let base = baseURL(host: host) else { throw PairingError.refused }
    // The verifier is taken now (used once, whatever the answer): a `begin` meanwhile makes a new
    // one for the next pair and is never lost or overwritten by this one.
    verifier = nil
    inFlight = true
    defer { inFlight = false }

    let person: PairPerson
    do {
      let (status, data) = try await http.post(base.appendingPathComponent("pair/preview"),
                                               json: JSONEncoder().encode(["code": code]))
      guard status == 200, let p = try? JSONDecoder().decode(PairPerson.self, from: data) else {
        log.log(.pairRefused, status)
        throw status >= 500 ? PairingError.network : PairingError.refused
      }
      person = p
    } catch let e as PairingError { throw e } catch { throw PairingError.network }
    log.log(.pairPreviewed)

    // the dialog shows on EVERY pairing. The preview names a person, not
    // an id, and the names are the server's (an attacker's code could carry anyone's), so a match
    // with the last person served proves nothing. `memory` is still kept; once the preview carries
    // an opaque person id, a match on that id may skip the dialog (the "same person" rule).
    guard await confirm.confirm(question: Self.question(person)) else {
      log.log(.pairDeclined)
      throw PairingError.declined
    }

    let body = RedeemBody(
      code: code, codeVerifier: v,
      device: .init(name: device.name, platform: "macos", osVersion: device.osVersion, helperVersion: device.appVersion))
    let (status, data): (Int, Data)
    do { (status, data) = try await http.post(base.appendingPathComponent("pair"), json: JSONEncoder().encode(body)) }
    catch { throw PairingError.network }
    guard status == 200, let a = try? JSONDecoder().decode(Answer.self, from: data),
      let id = a.deviceId, let exp = parseDate(a.accessExpiresAt)
    else {
      log.log(.pairRefused, status)
      throw status >= 500 ? PairingError.network : PairingError.refused
    }
    let tokens = DeviceTokens(host: host, deviceId: id, accessToken: a.accessToken, accessExpiresAt: exp, refreshToken: a.refreshToken)
    try store.save(tokens)
    memory.remember(person)
    log.log(.pairRedeemed)
    return tokens
  }
}

func parseDate(_ s: String) -> Date? {
  let f = ISO8601DateFormatter()
  f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  return f.date(from: s) ?? ISO8601DateFormatter().date(from: s)
}

/// the access token, refreshed shortly before it ends. A refresh token rotates once, so the
/// new pair is stored before it is used; a refusal means the device has ended (the person
/// disconnected, or the token was reused): the store is cleared and the part is unpaired.
public actor TokenManager {
  private let http: HTTPTransport
  private let store: TokenStore
  private let log: PartLog
  private let now: @Sendable () -> Date
  private var refreshing: Task<DeviceTokens, Error>?

  public init(http: HTTPTransport, store: TokenStore, log: PartLog, now: @escaping @Sendable () -> Date = { Date() }) {
    self.http = http; self.store = store; self.log = log; self.now = now
  }

  public enum Failure: Error, Equatable { case unpaired, ended, network }

  public func accessToken(forceRefresh: Bool = false) async throws -> DeviceTokens {
    guard let t = try store.load() else { throw Failure.unpaired }
    if !forceRefresh && t.accessExpiresAt.timeIntervalSince(now()) > 60 { return t }
    if let r = refreshing { return try await r.value }
    let task = Task { try await self.refresh(t) }
    refreshing = task
    defer { refreshing = nil }
    return try await task.value
  }

  private func refresh(_ t: DeviceTokens) async throws -> DeviceTokens {
    guard let base = baseURL(host: t.host) else { throw Failure.unpaired }
    let body = try JSONEncoder().encode(["deviceId": t.deviceId, "refreshToken": t.refreshToken])
    let (status, data): (Int, Data)
    do { (status, data) = try await http.post(base.appendingPathComponent("token"), json: body) }
    catch { throw Failure.network }
    if status == 401 {
      try? store.clear()
      log.log(.tokenRefused, status)
      throw Failure.ended
    }
    guard status == 200, let a = try? JSONDecoder().decode(Answer.self, from: data), let exp = parseDate(a.accessExpiresAt)
    else { throw Failure.network }
    var next = t
    next.accessToken = a.accessToken
    next.accessExpiresAt = exp
    next.refreshToken = a.refreshToken
    try store.save(next)
    log.log(.tokenRefreshed)
    return next
  }
}

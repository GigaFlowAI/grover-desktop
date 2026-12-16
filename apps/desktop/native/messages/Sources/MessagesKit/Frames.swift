import Foundation

// Swift mirrors of the device protocol's
// frames (`@grover/device-protocol`, `frames.ts` and `manifest.ts`). The fixtures in
// packages/device-protocol/fixtures/ are decoded by FramesTests and parsed by the TypeScript
// schemas, so the two sides cannot drift.

/// The device protocol this build speaks (`PROTOCOL` in `version.ts`).
public let deviceProtocol = "1.2"

/// Open JSON (a tool list, a JSON-RPC message). The part never looks inside a message.
public enum JSONValue: Codable, Equatable, Sendable {
  case null
  case bool(Bool)
  case number(Double)
  case string(String)
  case array([JSONValue])
  case object([String: JSONValue])

  public init(from decoder: Decoder) throws {
    let c = try decoder.singleValueContainer()
    if c.decodeNil() { self = .null }
    else if let v = try? c.decode(Bool.self) { self = .bool(v) }
    else if let v = try? c.decode(Double.self) { self = .number(v) }
    else if let v = try? c.decode(String.self) { self = .string(v) }
    else if let v = try? c.decode([JSONValue].self) { self = .array(v) }
    else { self = .object(try c.decode([String: JSONValue].self)) }
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.singleValueContainer()
    switch self {
    case .null: try c.encodeNil()
    case .bool(let v): try c.encode(v)
    case .number(let v): try c.encode(v)
    case .string(let v): try c.encode(v)
    case .array(let v): try c.encode(v)
    case .object(let v): try c.encode(v)
    }
  }

  public subscript(key: String) -> JSONValue? {
    if case .object(let o) = self { return o[key] }
    return nil
  }
}

/// The OS permissions the texts capabilities need (names come with Full Disk Access: no Contacts).
public enum PermissionKind: String, Codable, CaseIterable, Sendable {
  case fullDiskAccess = "full_disk_access"
  case automationMessages = "automation_messages"
}

public enum PermissionState: String, Codable, Sendable {
  case granted, missing, unknown
}

/// What the part may say instead of an answer (`deviceFailureSchema`).
public enum PartFailure: Codable, Equatable, Sendable {
  case devicePaused
  case needsPermission(PermissionKind)
  case notSent

  private enum Keys: String, CodingKey { case code, permission }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    switch try c.decode(String.self, forKey: .code) {
    case "device_paused": self = .devicePaused
    case "needs_permission": self = .needsPermission(try c.decode(PermissionKind.self, forKey: .permission))
    case "not_sent": self = .notSent
    default:
      throw DecodingError.dataCorruptedError(forKey: .code, in: c, debugDescription: "unknown failure")
    }
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: Keys.self)
    switch self {
    case .devicePaused: try c.encode("device_paused", forKey: .code)
    case .needsPermission(let p):
      try c.encode("needs_permission", forKey: .code)
      try c.encode(p, forKey: .permission)
    case .notSent: try c.encode("not_sent", forKey: .code)
    }
  }
}

/// One capability's state (`capabilityStateSchema`). The part never sets `via`: it runs them.
public struct CapabilityState: Codable, Equatable, Sendable {
  public var version: Int
  public var on: Bool
  public var paused: Bool
  public var permissions: [String: PermissionState]
  public var via: String?

  public init(version: Int = 1, on: Bool, paused: Bool, permissions: [String: PermissionState], via: String? = nil) {
    self.version = version; self.on = on; self.paused = paused; self.permissions = permissions; self.via = via
  }
}

/// `manifest@1` (`manifestSchema`): versions, booleans and permission states; no content.
public struct Manifest: Codable, Equatable, Sendable {
  public var v: Int
  public var platform: String
  public var osVersion: String
  public var appVersion: String
  public var capabilities: [String: CapabilityState]

  public init(v: Int = 1, platform: String, osVersion: String, appVersion: String, capabilities: [String: CapabilityState]) {
    self.v = v; self.platform = platform; self.osVersion = osVersion; self.appVersion = appVersion
    self.capabilities = capabilities
  }
}

/// What the part sends up (`deviceFrameSchema`, the part's subset).
public enum UpFrame: Codable, Equatable, Sendable {
  /// the protocol, the whole manifest and the core's tools.
  case hello(protocol: String, manifest: Manifest, tools: [JSONValue])
  /// the whole manifest again, on any change (it replaces the old pause frame).
  case manifest(Manifest)
  /// content-free; the count only.
  case changed(count: Int)
  case rpcAnswer(callId: String, message: JSONValue)
  case rpcFailure(callId: String, failure: PartFailure)

  private enum Keys: String, CodingKey {
    case type, `protocol`, manifest, tools, count, callId, message, failure
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    switch try c.decode(String.self, forKey: .type) {
    case "hello":
      self = .hello(
        protocol: try c.decode(String.self, forKey: .protocol),
        manifest: try c.decode(Manifest.self, forKey: .manifest),
        tools: try c.decode([JSONValue].self, forKey: .tools))
    case "manifest": self = .manifest(try c.decode(Manifest.self, forKey: .manifest))
    case "changed": self = .changed(count: try c.decode(Int.self, forKey: .count))
    case "rpc":
      let id = try c.decode(String.self, forKey: .callId)
      if let f = try c.decodeIfPresent(PartFailure.self, forKey: .failure) { self = .rpcFailure(callId: id, failure: f) }
      else { self = .rpcAnswer(callId: id, message: try c.decode(JSONValue.self, forKey: .message)) }
    default:
      throw DecodingError.dataCorruptedError(forKey: .type, in: c, debugDescription: "unknown frame")
    }
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: Keys.self)
    switch self {
    case .hello(let p, let m, let tools):
      try c.encode("hello", forKey: .type)
      try c.encode(p, forKey: .protocol)
      try c.encode(m, forKey: .manifest)
      try c.encode(tools, forKey: .tools)
    case .manifest(let m):
      try c.encode("manifest", forKey: .type)
      try c.encode(m, forKey: .manifest)
    case .changed(let n):
      try c.encode("changed", forKey: .type)
      try c.encode(n, forKey: .count)
    case .rpcAnswer(let id, let m):
      try c.encode("rpc", forKey: .type)
      try c.encode(id, forKey: .callId)
      try c.encode(m, forKey: .message)
    case .rpcFailure(let id, let f):
      try c.encode("rpc", forKey: .type)
      try c.encode(id, forKey: .callId)
      try c.encode(f, forKey: .failure)
    }
  }
}

/// What Grover sends down that the part acts on: one request, `{ type: 'rpc', callId, message }`.
public struct DownFrame: Codable, Equatable, Sendable {
  public let type: String
  public let callId: String
  public let message: JSONValue
}

public enum FrameCodec {
  public static func encode(_ frame: UpFrame) throws -> String {
    let enc = JSONEncoder()
    enc.outputFormatting = [.sortedKeys]
    return String(decoding: try enc.encode(frame), as: UTF8.self)
  }

  /// An `rpc` frame, or nil for anything else: `welcome`, a frame type a newer server adds, a
  /// line that doesn't parse. Unknown is ignored, never a reason to close.
  public static func decodeDown(_ text: String) -> DownFrame? {
    guard let f = try? JSONDecoder().decode(DownFrame.self, from: Data(text.utf8)), f.type == "rpc" else { return nil }
    return f
  }
}

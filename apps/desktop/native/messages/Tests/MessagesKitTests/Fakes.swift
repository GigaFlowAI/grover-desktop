import Foundation
import Testing
@testable import MessagesKit

// Fakes for the part's seams: no test touches Messages, Contacts, the Keychain, an Apple ID or a
// network, and none starts Node or the launcher.

final class Locked<T>: @unchecked Sendable {
  private var value: T
  private let lock = NSLock()
  init(_ v: T) { value = v }
  func with<R>(_ f: (inout T) -> R) -> R { lock.lock(); defer { lock.unlock() }; return f(&value) }
  var get: T { with { $0 } }
}

final class FakeStore: TokenStore, @unchecked Sendable {
  private let box: Locked<DeviceTokens?>
  init(_ t: DeviceTokens? = nil) { box = Locked(t) }
  func load() throws -> DeviceTokens? { box.get }
  func save(_ t: DeviceTokens) throws { box.with { $0 = t } }
  func clear() throws { box.with { $0 = nil } }
}

let T0 = Date(timeIntervalSince1970: 1_800_000_000)

func tokens(expiresIn: TimeInterval = 3600, access: String = "grv_dt_a", refresh: String = "grv_drt_a") -> DeviceTokens {
  DeviceTokens(host: "app.example.test", deviceId: "dev1", accessToken: access, accessExpiresAt: T0.addingTimeInterval(expiresIn), refreshToken: refresh)
}

/// Answers scripted (status, json) pairs in order and records each request.
final class StubHTTP: HTTPTransport, @unchecked Sendable {
  struct Request { let url: URL; let body: String }
  private let script: Locked<[(Int, String)]>
  let requests = Locked<[Request]>([])
  init(_ script: [(Int, String)]) { self.script = Locked(script) }
  func post(_ url: URL, json: Data) async throws -> (status: Int, body: Data) {
    requests.with { $0.append(.init(url: url, body: String(decoding: json, as: UTF8.self))) }
    let next = script.with { $0.isEmpty ? (500, "") : $0.removeFirst() }
    return (next.0, Data(next.1.utf8))
  }
}

func tokenJSON(access: String, refresh: String, expires: String = "2027-01-15T10:00:00.000Z", deviceId: String? = nil) -> String {
  let d = deviceId.map { "\"deviceId\":\"\($0)\"," } ?? ""
  return "{\(d)\"accessToken\":\"\(access)\",\"accessExpiresAt\":\"\(expires)\",\"refreshToken\":\"\(refresh)\"}"
}

final class MemorySink: LogSink, @unchecked Sendable {
  let lines = Locked<[String]>([])
  func write(_ line: String) { lines.with { $0.append(line) } }
}

struct FakeProbe: PermissionProbe {
  let states: Locked<[PermissionKind: PermissionState]>
  init(_ s: [PermissionKind: PermissionState]) { states = Locked(s) }
  func check(_ kind: PermissionKind) async -> PermissionState { states.get[kind] ?? .unknown }
}

/// A clock that never waits: it records the delays, and after `limit` of them it blocks until the
/// run is cancelled.
final class FakeClock: Clock, @unchecked Sendable {
  let sleeps = Locked<[Double]>([])
  let limit: Int
  init(limit: Int = .max) { self.limit = limit }
  func sleep(seconds: Double) async throws {
    let n = sleeps.with { $0.append(seconds); return $0.count }
    if n >= limit { try await Task.sleep(nanoseconds: 60_000_000_000) }
  }
}

final class FakeSocket: SocketConnection, @unchecked Sendable {
  let sent = Locked<[String]>([])
  let closed = Locked(false)
  private let cont: AsyncThrowingStream<String, Error>.Continuation
  private let iterator: Locked<AsyncThrowingStream<String, Error>.AsyncIterator>
  init() {
    let (s, c) = AsyncThrowingStream<String, Error>.makeStream()
    cont = c
    iterator = Locked(s.makeAsyncIterator())
  }
  func push(_ text: String) { cont.yield(text) }
  func end(code: Int?) { cont.finish(throwing: SocketClosed(code: code)) }
  func send(_ text: String) async throws { sent.with { $0.append(text) } }
  func receive() async throws -> String {
    var it = iterator.get
    guard let v = try await it.next() else { throw SocketClosed(code: nil) }
    iterator.with { $0 = it }
    return v
  }
  func close() { closed.with { $0 = true }; cont.finish() }
  /// The frames sent, decoded.
  var frames: [UpFrame] { sent.get.compactMap { try? JSONDecoder().decode(UpFrame.self, from: Data($0.utf8)) } }
}

/// Connects scripted sockets in order; `fail` entries fail the connect (with the code).
final class FakeSockets: SocketFactory, @unchecked Sendable {
  enum Step { case socket(FakeSocket), fail(Int?) }
  private let script: Locked<[Step]>
  let connects = Locked<[(host: String, token: String)]>([])
  init(_ script: [Step]) { self.script = Locked(script) }
  func connect(host: String, accessToken: String) async throws -> SocketConnection {
    connects.with { $0.append((host, accessToken)) }
    let step = script.with { $0.isEmpty ? Step.fail(nil) : $0.removeFirst() }
    switch step {
    case .socket(let s): return s
    case .fail(let code): throw SocketClosed(code: code)
    }
  }
}

func waitUntil(_ what: String = "", timeout: TimeInterval = 3, _ cond: @Sendable () -> Bool) async -> Bool {
  let end = Date().addingTimeInterval(timeout)
  while Date() < end {
    if cond() { return true }
    try? await Task.sleep(nanoseconds: 5_000_000)
  }
  return cond()
}

struct EchoCore: CoreBridge {
  var toolList: [JSONValue] = [.object(["name": .string("list_conversations")])]
  func tools() async -> [JSONValue] { toolList }
  func handle(_ request: JSONValue) async -> CoreOutcome {
    .answer(.object(["jsonrpc": .string("2.0"), "id": request["id"] ?? .null, "result": .object(["ok": .bool(true)])]))
  }
}

let identity = PartIdentity(version: "1.4.0", osVersion: "15.2")
let granted: [PermissionKind: PermissionState] = [.fullDiskAccess: .granted, .automationMessages: .granted]
let sampleRequest = #"{"type":"rpc","callId":"0b6f6a54-2f4d-4f0e-8d54-6a1d7a6a3f10","message":{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"list_conversations","arguments":{}}}}"#

func connection(_ s: FakeSocket, probe: FakeProbe = FakeProbe(granted), core: CoreBridge = EchoCore(),
                paused: Bool = false, clock: Clock = FakeClock(limit: 1),
                log: PartLog = PartLog(sink: MemorySink())) -> PartConnection {
  PartConnection(
    tokens: TokenManager(http: StubHTTP([]), store: FakeStore(tokens()), log: log, now: { T0 }),
    sockets: FakeSockets([.socket(s)]), clock: clock, walker: PermissionWalker(probe: probe),
    core: core, identity: identity, log: log, paused: paused)
}

/// The repository's root, from this file (`apps/desktop/native/messages/Tests/MessagesKitTests/`).
let repoRoot = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
  .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
  .deletingLastPathComponent()
/// This package's root.
let packageRoot = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
let protocolFixtures = repoRoot.appendingPathComponent("packages/device-protocol/fixtures")

func fail(_ message: String = "") { Issue.record(Comment(rawValue: message)) }

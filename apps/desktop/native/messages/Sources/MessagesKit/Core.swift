import Foundation

// the TypeScript core (`packages/local-imessage`, on the pinned Node runtime) is the
// part's MCP server. The connection talks to it through this protocol; `NoCore` offers no tools,
// so Grover can't call anything (a part whose core is missing).

public indirect enum CoreOutcome: Equatable, Sendable {
  case answer(JSONValue)
  case failure(PartFailure)
  /// A JSON-RPC notification has no answer; nothing is sent.
  case noReply
  /// the core refused the call under its manifest and ran nothing; the outcome is what to
  /// answer, and the part sends Grover a fresh manifest.
  case refused(CoreOutcome)
}

public protocol CoreBridge: Sendable {
  /// The core's own `tools/list` (read-only tools only are offered by Grover).
  func tools() async -> [JSONValue]
  /// One JSON-RPC request in, its answer or a typed failure out.
  func handle(_ request: JSONValue) async -> CoreOutcome
  /// Grover's one send (`grover/send_message`), on its own envelope, never the
  /// read path. Once it may have reached Messages, every answer is the core's outcome or `unknown`;
  /// `.failure` only when nothing was sent.
  func send(_ request: JSONValue) async -> CoreOutcome
  /// the part's latest manifest, which the core guards every call with.
  func setManifest(_ manifest: Manifest) async
  /// Stops the core (forget, quit).
  func stop() async
  /// Starts the core now, so its watch runs before any call (once paired).
  func start() async
  /// where the core's content-free nudge (a count) goes.
  func setOnNudge(_ fn: @escaping @Sendable (Int) async -> Void) async
}

/// The JSON-RPC method of Grover's send (`IMESSAGE_SEND_METHOD` in `@grover/device-protocol`).
public let sendMethod = "grover/send_message"

extension CoreBridge {
  /// A bridge without a send path sends nothing.
  public func send(_ request: JSONValue) async -> CoreOutcome { .failure(.notSent) }
  public func setManifest(_ manifest: Manifest) async {}
  public func stop() async {}
  public func start() async {}
  public func setOnNudge(_ fn: @escaping @Sendable (Int) async -> Void) async {}
}

public struct NoCore: CoreBridge {
  public init() {}
  public func tools() async -> [JSONValue] { [] }
  public func handle(_ request: JSONValue) async -> CoreOutcome {
    guard case .object(let o) = request, let id = o["id"] else { return .noReply }
    return .answer(.object([
      "jsonrpc": .string("2.0"), "id": id,
      "error": .object(["code": .number(-32601), "message": .string("No tools yet")]),
    ]))
  }
}

/// chats Grover never reads, by the chat's identifier (`chat.guid`). Kept on the Mac in one
/// small file; the part's own window edits it, the core reads it on every call and excludes these
/// chats from every read.
public struct ExcludedChats: Codable, Equatable, Sendable {
  public private(set) var chatIds: [String]
  public init(chatIds: [String] = []) { self.chatIds = chatIds }
  public mutating func add(_ id: String) { if !chatIds.contains(id) { chatIds.append(id) } }
  public mutating func remove(_ id: String) { chatIds.removeAll { $0 == id } }
}

/// The excluded-chats file (`~/Library/Application Support/Grover/messages/excluded-chats.json`):
/// `{ "chatIds": [...] }`, the shape the core's `fileExclusions` reads. A file that exists but
/// can't be read makes the core refuse every read (it fails closed), so a write is atomic.
public struct ExcludedChatsFile: Sendable {
  public let url: URL
  public init(url: URL) { self.url = url }

  public func load() -> ExcludedChats {
    (try? JSONDecoder().decode(ExcludedChats.self, from: Data(contentsOf: url))) ?? ExcludedChats()
  }

  /// True when the file exists but does not parse: the core then reads nothing (fail closed), and
  /// the window says so instead of blaming Full Disk Access.
  public func isUnreadable() -> Bool {
    guard FileManager.default.fileExists(atPath: url.path) else { return false }
    return (try? JSONDecoder().decode(ExcludedChats.self, from: Data(contentsOf: url))) == nil
  }

  /// Adds or removes one chat and writes the whole list; returns the new list.
  @discardableResult
  public func set(_ id: String, excluded: Bool) throws -> ExcludedChats {
    // A file that exists but does not parse is left alone: writing over it would drop the person's
    // other exclusions. (The core already refuses every read while it is unreadable.)
    var list: ExcludedChats
    if FileManager.default.fileExists(atPath: url.path) {
      list = try JSONDecoder().decode(ExcludedChats.self, from: Data(contentsOf: url))
    } else {
      list = ExcludedChats()
    }
    if excluded { list.add(id) } else { list.remove(id) }
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try JSONEncoder().encode(list).write(to: url, options: .atomic)
    return list
  }
}

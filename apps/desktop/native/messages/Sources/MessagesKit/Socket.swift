import Foundation

// the part's own outbound socket, `wss://<host>/api/v1/local/socket`,
// with `Authorization: Bearer <access token>` and no Origin header (URLSession adds none; the API
// refuses an upgrade that carries one). Nothing listens on the network.

public protocol SocketConnection: Sendable {
  func send(_ text: String) async throws
  /// The next text frame; throws `SocketClosed` when the server (or the network) ends it.
  func receive() async throws -> String
  func close()
}

public struct SocketClosed: Error, Equatable {
  /// The WebSocket close code, or an HTTP status for a refused upgrade, or nil (network lost).
  public let code: Int?
  public init(code: Int?) { self.code = code }
}

public protocol SocketFactory: Sendable {
  func connect(host: String, accessToken: String) async throws -> SocketConnection
}

/// The API closes a socket 4001 when its token is no longer valid; an upgrade refused with 401 is
/// the same: refresh, then connect again.
public func isTokenFailure(_ e: SocketClosed) -> Bool { e.code == 4001 || e.code == 401 }

/// Frames over 2 MB + 64 KB close the socket (1009); the part never sends one that large.
public let maxFrameBytes = 2_000_000

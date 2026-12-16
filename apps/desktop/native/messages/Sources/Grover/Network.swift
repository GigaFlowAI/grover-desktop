import Foundation
import MessagesKit

struct URLSessionTransport: HTTPTransport {
  func post(_ url: URL, json: Data) async throws -> (status: Int, body: Data) {
    var req = URLRequest(url: url)
    req.httpMethod = "POST"
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.httpBody = json
    let (data, resp) = try await URLSession.shared.data(for: req)
    return ((resp as? HTTPURLResponse)?.statusCode ?? 0, data)
  }
}

/// `Authorization: Bearer <access token>`, and no Origin header (URLSession sends none).
struct URLSessionSocketFactory: SocketFactory {
  func connect(host: String, accessToken: String) async throws -> SocketConnection {
    let local = isLocalHost(host)
    guard let url = URL(string: "\(local ? "ws" : "wss")://\(host)/api/v1/local/socket") else {
      throw SocketClosed(code: nil)
    }
    var req = URLRequest(url: url)
    req.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
    let task = URLSession.shared.webSocketTask(with: req)
    task.maximumMessageSize = maxFrameBytes + 65_536
    task.resume()
    // A refused upgrade (401) surfaces as the first receive failing; probe with a ping so the
    // connect itself reports it before the hello is sent.
    return try await withCheckedThrowingContinuation { cont in
      task.sendPing { error in
        if error == nil { cont.resume(returning: URLSessionSocket(task: task)) }
        else {
          let status = (task.response as? HTTPURLResponse)?.statusCode
          cont.resume(throwing: SocketClosed(code: status))
        }
      }
    }
  }
}

final class URLSessionSocket: SocketConnection, @unchecked Sendable {
  let task: URLSessionWebSocketTask
  init(task: URLSessionWebSocketTask) { self.task = task }

  func send(_ text: String) async throws {
    do { try await task.send(.string(text)) } catch { throw closed() }
  }

  func receive() async throws -> String {
    do {
      switch try await task.receive() {
      case .string(let s): return s
      case .data(let d): return String(decoding: d, as: UTF8.self)
      @unknown default: throw SocketClosed(code: nil)
      }
    } catch let e as SocketClosed { throw e }
    catch { throw closed() }
  }

  func close() { task.cancel(with: .normalClosure, reason: nil) }

  private func closed() -> SocketClosed {
    let raw = task.closeCode.rawValue
    return SocketClosed(code: raw == 0 ? nil : raw)
  }
}

import Foundation

// reconnect with a 1 s to 10 s backoff, on an injected clock.

public protocol Clock: Sendable {
  func sleep(seconds: Double) async throws
}

public struct SystemClock: Clock {
  public init() {}
  public func sleep(seconds: Double) async throws {
    try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
  }
}

/// 1, 2, 4, 8, 10, 10, … seconds; a good connection starts it over.
public struct Backoff: Sendable {
  public static let first = 1.0, cap = 10.0
  private var attempt = 0
  public init() {}
  public mutating func next() -> Double {
    defer { attempt += 1 }
    return min(Self.cap, Self.first * pow(2, Double(attempt)))
  }
  public mutating func reset() { attempt = 0 }
}

import Foundation
import MessagesKit

// launches the TypeScript core on the pinned Node in the part's bundle exactly as
// `CoreCommand` says (`Contents/MacOS/node --disable-sigusr1 Contents/Resources/core.js`, an empty
// environment). The core is a child of this process, so it holds the part's Full Disk Access grant
// (a real-Mac check). Its stdout is the reply channel; its stderr is thrown away (nothing
// it prints is logged).

struct NodeCoreLauncher: CoreLauncher {
  func launch() throws -> CoreChannel {
    let cmd = CoreCommand.inBundle(contents: Bundle.main.bundleURL.appendingPathComponent("Contents"))
    guard FileManager.default.isExecutableFile(atPath: cmd.executable.path),
      let core = cmd.arguments.last, FileManager.default.fileExists(atPath: core)
    else { throw CocoaError(.fileNoSuchFile) }

    let process = Process()
    process.executableURL = cmd.executable
    process.arguments = cmd.arguments
    process.environment = cmd.environment  // empty: nothing of this process's environment passes
    let stdin = Pipe(), stdout = Pipe()
    process.standardInput = stdin
    process.standardOutput = stdout
    process.standardError = FileHandle.nullDevice
    // A write to a core that has exited must be an error, never a SIGPIPE that ends the part.
    signal(SIGPIPE, SIG_IGN)
    try process.run()
    return NodeCoreChannel(process: process, stdin: stdin.fileHandleForWriting, stdout: stdout.fileHandleForReading)
  }
}

final class NodeCoreChannel: CoreChannel, @unchecked Sendable {
  private let process: Process
  private let stdin: FileHandle
  private var lines: AsyncLineSequence<FileHandle.AsyncBytes>.AsyncIterator
  private let lock = NSLock()

  init(process: Process, stdin: FileHandle, stdout: FileHandle) {
    self.process = process; self.stdin = stdin
    lines = stdout.bytes.lines.makeAsyncIterator()
  }

  func write(_ line: String) throws {
    lock.lock(); defer { lock.unlock() }
    try stdin.write(contentsOf: Data((line + "\n").utf8))
  }

  func readLine() async -> String? {
    // One reader at a time (ProcessCore's); the iterator is only touched here.
    try? await lines.next()
  }

  func terminate() {
    try? stdin.close()
    if process.isRunning { process.terminate() }
  }
}

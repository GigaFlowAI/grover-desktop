// swift-tools-version:5.9
import PackageDescription

// The Grover desktop app's Messages part: the nested login item
// `Grover.app/Contents/Library/LoginItems/Grover.app` that runs the texts core; macOS attributes
// its Full Disk Access and Automation to the main app. Not in the pnpm workspace:
// `swift build` and `swift test` run here, on a Mac. `MessagesKit` is everything testable without
// a Mac's privileges (frames, the manifest, the core over stdio, the control socket, pairing,
// reconnect, log codes); `Grover` is the launcher that wires it to AppKit, the Keychain, the
// permission probes and the bundled Node.
let package = Package(
  name: "GroverMessages",
  platforms: [.macOS(.v14)],
  products: [
    .library(name: "MessagesKit", targets: ["MessagesKit"]),
    .executable(name: "Grover", targets: ["Grover"]),
  ],
  targets: [
    .target(name: "MessagesKit"),
    .executableTarget(name: "Grover", dependencies: ["MessagesKit"]),
    // The frame and control fixtures are read from packages/device-protocol by path, not copied.
    .testTarget(name: "MessagesKitTests", dependencies: ["MessagesKit"]),
  ]
)

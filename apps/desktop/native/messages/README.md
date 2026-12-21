# The Messages part (Swift launcher)

The part of the Grover desktop app that reads and sends texts. It ships inside the app as the
nested login item `Grover.app/Contents/Library/LoginItems/Grover.app` (display name **Grover**,
bundle id `ai.trygrover.desktop.messages`), is started by launchd, and runs the texts core. macOS attributes its privacy requests to the main
app, so Full Disk Access and Automation are the main app's grants.

```text
browser part ── control.sock (messages-control@1, peer code-signature check) ──► Grover (this launcher)
Grover ── stdio (one JSON line each way) ──► node --disable-sigusr1 core.js   (packages/local-imessage)
Grover ── wss …/api/v1/local/socket (its own token, no Origin) ──────────────► the Grover platform
```

| Piece                   | Where                     | What                                                                                                                     |
| ----------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `MessagesKit`           | `Sources/MessagesKit/`    | Frames, the manifest, the core over stdio, the control socket, pairing (PKCE), reconnect, log codes; everything testable |
| `Grover` (the launcher) | `Sources/Grover/`         | Wires the kit to AppKit, the Keychain, the permission probes, the peer check and the bundled Node                        |
| Tests                   | `Tests/MessagesKitTests/` | Fakes only; they read the protocol's fixtures from `packages/device-protocol/fixtures/`                                  |

## Run the tests (on a Mac)

```sh
swift test --package-path apps/desktop/native/messages
```

The tests use Swift Testing. With Xcode installed that is all; with the Command Line Tools alone,
point the build at the tools' Testing framework:

```sh
F=/Library/Developer/CommandLineTools/Library/Developer/Frameworks
L=/Library/Developer/CommandLineTools/Library/Developer/usr/lib
swift test --package-path apps/desktop/native/messages -Xswiftc -F$F -Xlinker -F$F \
  -Xlinker -rpath -Xlinker $F -Xlinker -rpath -Xlinker $L
```

No test reads `~/Library/Messages`, Contacts or the Keychain, starts Node, or launches the part.

## How the app's mac build uses it

`apps/desktop/build/messages/build.sh` builds the `Grover` executable once per architecture and
joins them with `lipo`, puts it at `Contents/MacOS/Grover` next to the pinned Node
(`Contents/MacOS/node`), the bundled core at `Contents/Resources/core.js`, and the part's
`Info.plist` (`apps/desktop/build/messages/Info.plist`: `GroverHost`, `GroverTeamID`, no URL
scheme). The launcher reads `GroverHost`, `GroverTeamID` and `CFBundleShortVersionString` from
its bundle; the dev flavour compiles with `-DGROVER_DEV`, which allows only a Grover on this Mac.

Files on the Mac: `~/Library/Application Support/Grover/messages/` (the control socket, the
excluded-chats list, the send ledger), `~/Library/Logs/Grover/messages.log` (codes only), and the
Keychain item `ai.trygrover.desktop.messages`.

# @grover/device-protocol

The one contract between the Grover platform and a person's own device: the Grover desktop app
and its Messages part. Pairing, the device socket's frames, and the machine-capability manifest
and catalog. It imports `zod` (and `ignore`, for the canvas folder rule) only, has no private dependency, and is public under Apache-2.0.

```text
device ── POST /local/pair · /local/token · …/child-pair (pairing.ts) ──────────► Grover platform
device ── wss …/local/socket: hello { protocol, manifest, tools } ─────────────► readDeviceFrame
device ◄─ welcome { protocol, features, capabilities } ── welcomeFor(protocol) ── server
device ── manifest { manifest } on any change · changed · rpc answers ─────────► readDeviceFrame
device ── rpc { notifications/grover/tab | step } (tools/tabs.ts) ─────────────► readTabNotice
device ── quitting, once, as the app quits (1.1) ──────────────────────────────► readDeviceFrame
device ◄─ rpc { grover/frames { tab, fps } } while someone watches (1.2; not sent yet) ─ server
device ── rpc { notifications/grover/frame { tab, seq, jpeg } } (1.2) ────────────► readFrameNotice
device ◄─ rpc { tools/call view_* } (1.3, browser.view; held, never listed) ─────── view host
device ── agent_session.heartbeat { sessionId } every 60 s per live session (1.4) ─► readDeviceFrame
device ── pty.plan { rid, grant } (1.4; a local agent session's launch grant) ──► readDeviceFrame
device ◄─ pty.plan { rid, plan } or { rid, refused: 'grant' } (1.4) ─ readServerFrame ── server
device ◄─ rpc { tools/call folder_list | folder_read } (1.5, folder.read; held, never listed) ─ server
device ◄─ rpc { tools/call canvas_inputs } (1.6, canvas.inputs; held, never listed) ─────── server
device ◄─ rpc { callId, message } ─ readServerFrame ─────────────────────────────── server
device ═ wss …/local/canvas-tunnel: binary frames (canvas-tunnel.ts) ═════════════ server
```

## Rules

| Rule                 | What it means                                                                                                                                                                             |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Strict send          | A sender validates with the `*Schema` names (strict objects) before it sends                                                                                                              |
| Tolerant receive     | A receiver reads with `readDeviceFrame` / `readServerFrame` / `readManifest`: unknown fields stripped, an unknown frame type ignored (`unknown_type`), never a reason to close the socket |
| Unknown capabilities | Dropped and named in `ignored` (`unknown_id`, `off_platform`, `not_sender`, `unreadable`); the rest of the manifest is used                                                               |
| Versions             | `MAJOR.MINOR`; a minor only adds. `negotiate()` picks the lower minor of one major. A capability is served at the lower of the two versions (`commonCapabilities`)                        |
| Absent, not denied   | A manifest lists a capability only when its platform supports it; there is no "unsupported" value                                                                                         |
| No content           | A manifest carries versions, booleans and permission states: no message, name, handle or token                                                                                            |
| Kept fixtures        | `fixtures/<major>.<minor>/` is kept for every released minor and parsed by the server's receive parsers forever                                                                           |

## Exports

### Version (`version.ts`)

| Name                                      | What                                                                                            |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `PROTOCOL`, `PROTOCOL_MAJOR`              | The version this build speaks (`'1.4'`, `1`)                                                    |
| `protocolSchema`                          | A `MAJOR.MINOR` string                                                                          |
| `PROTOCOL_FEATURES`, `featuresOf(v)`      | The frame types each minor adds; the features of a version this build knows                     |
| `parseProtocol(v)`                        | `{ major, minor }` or null                                                                      |
| `negotiate(mine, theirs)` → `Negotiation` | `{ ok: true, protocol, features }` or `{ ok: false, why: 'unreadable' \| 'unsupported_major' }` |

### Platforms and permissions (`os.ts`)

| Name                                   | What                                                                 |
| -------------------------------------- | -------------------------------------------------------------------- |
| `PLATFORMS`, `Platform`                | `macos`, `windows`, `linux`: the only place a platform name lives    |
| `PERMISSIONS`, `Permission`            | `full_disk_access`, `automation_messages` (`contacts`: older frames) |
| `PERMISSION_STATES`, `PermissionState` | `granted`, `missing`, `unknown` (counts as not granted)              |
| `VENDOR_KEY`, `SEMVER`                 | The vendor-key and `x.y.z` patterns                                  |

### Capability catalog (`capabilities.ts`)

| Name                                                          | What                                                                                                                        |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `CAPABILITY_IDS`, `CapabilityId`                              | `browser.tabs`, `texts.read`, `texts.send`, `texts.watch`, `browser.view` (1.3), `folder.read` (1.5), `canvas.inputs` (1.6) |
| `CAPABILITIES`, `CapabilityEntry`                             | Per id: `version`, `platforms`, `permissions`, `tools`, `methods` (never allow-listed), `frames`, `vendor`, `summary`       |
| `DESKTOP_VENDOR`, `TEXTS_VENDOR`                              | `grover-desktop`, `imessage`                                                                                                |
| `isCapabilityId(id)`                                          | Whether this build's catalog knows an id                                                                                    |
| `capabilityOfTool`, `capabilityOfMethod`, `capabilityOfFrame` | The one capability that owns a tool, held-path method or frame type, or null                                                |
| `capabilitiesRunBy(vendor)`                                   | The capabilities a vendor's device runs                                                                                     |
| `catalogVersions()`                                           | Every id at this build's version (what `welcome` lists)                                                                     |
| `commonCapabilities(mine, theirs)`                            | Ids both know, at the lower version                                                                                         |

### Manifest (`manifest.ts`)

| Name                                          | What                                                                                                                                          |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `MANIFEST_VERSION`                            | `1`                                                                                                                                           |
| `manifestSchema`, `Manifest`                  | Strict send: `v`, `platform`, `osVersion`, `appVersion`, `capabilities`; refuses an off-platform key or a permission the catalog doesn't name |
| `capabilityStateSchema`, `CapabilityState`    | `{ version, on, paused, permissions, via? }`                                                                                                  |
| `osVersionSchema`                             | An OS version, no free text                                                                                                                   |
| `readManifest(json, sender)` → `ManifestRead` | Tolerant receive: `{ ok: true, manifest, ignored }` or `{ ok: false }`                                                                        |
| `ManifestSender`                              | `{ vendor, hosts? }`: who sent it, from its token; `hosts` are the vendors it may report `via`                                                |
| `IgnoredCapability`, `IgnoredWhy`             | `{ id, why }`; log each as `capability_ignored`                                                                                               |
| `MANIFEST_KEYS_MAX`                           | 64                                                                                                                                            |
| `toolIsListed(manifest, tool)`                | Whether a tool's capability is listed; a device answers any other `method_not_found`                                                          |

### Frames (`frames.ts`)

| Name                                                                 | What                                                                                                                   |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `LOCAL_SOCKET_PATH`, `LOCAL_FRAME_MAX`, `LOCAL_PING_MS`, `TOOLS_MAX` | `/local/socket`, 2 MB, 30 s, 64                                                                                        |
| `helloFrameSchema`, `HelloFrame`                                     | `{ type: 'hello', protocol, manifest, tools }`                                                                         |
| `manifestFrameSchema`, `ManifestFrame`                               | `{ type: 'manifest', manifest }`, the whole manifest on any change                                                     |
| `nudgeFrameSchema`, `NudgeFrame`                                     | `{ type: 'changed', count }` (the `texts.watch` frame)                                                                 |
| `quittingFrameSchema`, `QuittingFrame`                               | `{ type: 'quitting' }` (1.1): the app is quitting; a socket that drops without it is a lost connection                 |
| `agentSessionHeartbeatFrameSchema`, `AgentSessionHeartbeatFrame`     | `{ type: 'agent_session.heartbeat', sessionId }` (1.4): one live agent session's beat; no token, no bytes              |
| `AGENT_SESSION_HEARTBEAT_MS`                                         | 60 s: how often the desktop beats each live agent session                                                              |
| `rpcFrameSchema`, `RpcFrame`, `jsonRpcMessageSchema`                 | `{ type: 'rpc', callId, message?, failure? }`, both ways                                                               |
| `deviceFailureSchema`, `DeviceFailure`                               | `device_paused`, `needs_permission { permission }`, `not_sent`                                                         |
| `deviceFrameSchema`, `DeviceFrame`                                   | Every frame a device sends (strict)                                                                                    |
| `welcomeFrameSchema`, `WelcomeFrame`                                 | `{ type: 'welcome', protocol, features, capabilities }`                                                                |
| `serverFrameSchema`, `ServerFrame`                                   | Every frame the server sends (strict)                                                                                  |
| `welcomeFor(deviceProtocol)`                                         | The server's `welcome` for a hello, or null for another major                                                          |
| `readDeviceFrame(json, sender)` → `DeviceFrameRead`                  | Server's tolerant receive. `sender` is `DeviceSender` (the `ManifestSender`); a hello without `protocol` is unreadable |
| `ReceivedDeviceFrame`                                                | What it returns: a hello's manifest already read                                                                       |
| `readServerFrame(json)` → `ServerFrameRead`                          | The device's tolerant receive; unknown capability ids in `welcome` dropped and named                                   |
| `rpcMessageKind(message)`                                            | `request`, `notification`, `answer` or `unreadable`                                                                    |
| `METHOD_NOT_FOUND`, `methodNotFound(id)`                             | JSON-RPC's -32601 and its answer                                                                                       |

### Launch plans (`pty-plan.ts`, 1.4)

| Name                                             | What                                                                                                                                                              |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PTY_PLAN_FRAME`                                 | `'pty.plan'`, the frame type both ways                                                                                                                            |
| `ptyGrantSchema`                                 | A launch grant: base64url, 32 to 128 characters; one use, within 60 s of the session's start                                                                      |
| `PTY_PLAN_DIRS`                                  | The placeholder folders a plan is built with (`/__grover__/workspace`, `/__grover__/config`); the desktop replaces them in argv, env values and file text         |
| `ptyPlanSchema`, `PtyPlan`                       | `{ session, binary, argv, env, inherit, files, signals }`: what the desktop spawns; no prompt text, no credential (`inherit` names env the desktop copies itself) |
| `PTY_PLAN_ARG_MAX`, `PTY_PLAN_ENV_MAX`           | The longest one argv entry (32,000 characters, from 8,000 on 2026-12-20: Claude Code's whole prompt is one argument) and one env value (8,000) may be             |
| `ptyPlanAskFrameSchema`, `PtyPlanAskFrame`       | Device → server `{ type: 'pty.plan', rid, grant }`                                                                                                                |
| `ptyPlanAnswerFrameSchema`, `PtyPlanAnswerFrame` | Server → device `{ type: 'pty.plan', rid, plan }` or `{ type: 'pty.plan', rid, refused: 'grant' }`, exactly one                                                   |

### Pairing (`pairing.ts`)

`PAIR_CODE_ALPHABET`, `PAIR_CODE_LENGTH`, `pairCodeSchema`, `codeVerifierSchema`,
`deviceInfoSchema` / `DeviceInfo`, `pairRedeemInputSchema` / `PairRedeemInput`,
`pairRedeemAnswerSchema` / `PairRedeemAnswer`, `deviceRefreshInputSchema` / `DeviceRefreshInput`,
`deviceRefreshAnswerSchema` / `DeviceRefreshAnswer`; one pairing (the app pairs its Messages part
as a child device with the host's token): `codeChallengeSchema`, `childPairInputSchema` /
`ChildPairInput`, `childPairAnswerSchema` / `ChildPairAnswer` (`POST /local/devices/child-pair`),
`childEndInputSchema` / `ChildEndInput`, `childEndAnswerSchema` / `ChildEndAnswer`
(`POST /local/devices/child-end`: the app ends its part's device when the part can't start),
`pairPreviewInputSchema` / `PairPreviewInput`, `pairPreviewAnswerSchema` / `PairPreviewAnswer`
(`POST /local/pair/preview`: the first name and business name of a live code, nothing else).

### The desktop bridge's setup (`bridge.ts`, `setup@1`)

What the first-run pages and the Grover desktop app share for `window.groverDesktop.setup`.

| Name                                                                                                                               | What                                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `SETUP_CAPABILITY`, `SETUP_POLL_MS`                                                                                                | `setup@1`; a page polls `status()` at most every 2 s                                                                |
| `DESKTOP_START_PATH`, `DESKTOP_CONNECT_PATH`                                                                                       | The first-run page in the app; the page `signIn()` opens in the person's own browser                                |
| `DESKTOP_DOWNLOAD_PLATFORMS`                                                                                                       | The computers the published download runs on (the Mac build only, for now)                                          |
| `SETUP_PANES` / `setupPaneSchema`, `SETUP_DRAG_ITEMS` / `setupDragItemSchema`, `PERMISSION_PANES`                                  | The fixed System Settings panes, the one drag tile (`messages`), and the pane for each permission                   |
| `permissionsOf(ids)`, `TEXTS_PERMISSIONS`                                                                                          | The permissions some capabilities need, from the catalog, in order                                                  |
| `textsSetupStatusSchema`, `setupStatusSchema` (`TEXTS_SETUP_STATES`, `BACKGROUND_STATES`)                                          | `status()`: paired, device name, and `texts` only where a provider brings texts; states only, no content            |
| `setupResultSchema`, `SETUP_FAILURES`, `setupPairArgsSchema`, `setupPaneArgsSchema`, `setupDragArgsSchema`, `setupPauseArgsSchema` | The calls' answers and arguments                                                                                    |
| `pairLinkHostOk(link, host)`                                                                                                       | A `grover://pair` link is taken only for the build's host                                                           |
| `textsSteps(texts)` → `{ steps, next }`                                                                                            | The texts steps from the catalog's permissions (plus Allow in the Background when asked); `next` is where to resume |
| `STEP_WORDS`, `SETUP_HINTS`, `SETUP_DONE_WORDS`, `DRAG_TILE_LABEL`, `STILL_WAITING_HINT_MS`, `setupHints(texts, ms)`               | Each step's words, the Full Disk Access still-waiting hint and the done screen; "Grover" is the only name           |

### Tools (`tools/`)

| File               | Names                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `texts.ts`         | `IMESSAGE_READ_TOOLS` and each input schema, `IMESSAGE_LIMITS`, `IMESSAGE_QUERY_MAX`, `MESSAGE_CURSOR`, `ConversationSummary`, `TextMessage`, `ChangesAnswer`, `UNREADABLE_MESSAGE`; the held send: `IMESSAGE_SEND_METHOD`, `imessageSendInput`, `imessageSendOutcome` and their generic `LOCAL_SEND_*` names                                                                                                                                                                                                                                                                                                                                                                                                |
| `tabs.ts`          | `TAB_TOOL_NAMES`, `TabToolName`; the `tab` and `step` notifications: `TAB_NOTICE_METHOD`, `STEP_NOTICE_METHOD`, `tabNoticeSchema`, `stepNoticeSchema` (`outcome` on a settled `tab_finish`, 1.1), `tabNotificationSchema`, `stepNotificationSchema`, and the tolerant `readTabNotice(message)`; 1.2: `TAB_FRAME_LIMITS`, `TAB_PROOF_LIMITS`, `base64Length`, `FRAME_NOTICE_METHOD`, `FRAMES_REQUEST_METHOD`, `frameNoticeSchema`, `framesRequestSchema` and their notifications, the tolerant `readFrameNotice(message)`; a tool's answer `tabAnswerSchema` with an act's `tabProofSchema`, read by the server with `readTabAnswer(structured)`                                                              |
| `view.ts`          | 1.3, `browser.view` (Grover's view hosted on the desktop): `VIEW_METHODS` (held methods, never tools), `VIEW_INPUTS` and `VIEW_ANSWERS` (strict, per method), `VIEW_FAILURE_CODES`, `viewFailureSchema`, `viewResult` (the desktop's answer), the tolerant `readViewAnswer(method, result)`, `VIEW_PAGES_MAX`, `VIEW_SNAPSHOT_LIMITS`, `VIEW_PLAN_MAX`, `VIEW_PROFILES` and the page, snapshot, input and site-state schemas                                                                                                                                                                                                                                                                         |
| `folder.ts`        | 1.5, `folder.read`: `FOLDER_METHODS` (`folder_list`, `folder_read`; held methods, never tools), `FOLDER_INPUTS` (strict; `folder_read`'s optional `serve: true` is the canvas app's read, which skips `.gitignore`) and `FOLDER_ANSWERS` (strict), `FOLDER_LIMITS` (2000 entries, 16 levels, 300-character paths, 1 MiB a read, 10 s a call), `FOLDER_FAILURE_CODES`, `folderFailureSchema`, `folderEntrySchema`, `folderSessionSchema`, `folderPath(raw)` (a path inside the folder or null), `folderResult` (the desktop's answer), `isFolderMethod`, the tolerant `readFolderAnswer(method, result)`  |
| `canvas-inputs.ts` | 1.6, `canvas.inputs` (an ask's chat files placed in a shared agent session's folder at `inputs/<ask>/<name>`, placed by the server): `CANVAS_INPUTS_METHODS` (`canvas_inputs`; a held method, never a tool), `CANVAS_INPUTS_INPUTS` (strict: the session, the files to place, each with its ask, name, presigned `fileLinkSchema` link and an optional `convert: 'jpeg'`, and the files to remove), `CANVAS_INPUTS_ANSWERS` (`placed`, `failed`, `removed`), `CANVAS_INPUTS_LIMITS` (50 to place, 500 to remove, 50 MB a file, 25 s a call), `CANVAS_INPUTS_FAILURE_CODES`, `inputAskSchema`, `inputNameSchema`, `canvasInputsResult`, `isCanvasInputsMethod`, the tolerant `readCanvasInputsAnswer(result)` |
| `links.ts`         | `toolLinkSchema`, `ToolLink`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `file-links.ts`    | The presigned links the server hands the desktop for a Mac session's files: `fileLinkTarget(link, origin)` (the URL the desktop fetches, or null: an https S3 bucket host, or the fake store's `/api/v1/dev/files/<token>` on the desktop's own origin; nothing else), `fileLinkSchema` (`{ link, bytes }`, the exact length), `FILE_LINK_SECONDS` (900), `FILE_LINK_MAX_CHARS`, `FILE_LINK_MAX_BYTES` (200 MB), `DEV_FILE_LINK_PATH`                                                                                                                                                                                                                                      |

`JsonValue` (`json.ts`) types the open parts of a frame.

### The canvas folder rule (`canvas-folder.ts`)

What a channel sees of a coding session's folder (`~/.grover/sessions/<id>/`) on every host: only
its `canvas/` subfolder, no dotfile, no `node_modules`, no symlink, and nothing its `.gitignore`
files exclude (matched by the `ignore` package; a `.gitignore` that can't be read whole hides its
folder). The cloud box and the desktop's folder capability both use it, so a channel sees the
same files of a session on either host.

| Name                                     | What                                                                                           |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `SESSIONS_HOME`, `CANVAS_FOLDER`         | `.grover/sessions` (under the host user's home), `canvas`                                      |
| `canvasPath(raw)`                        | A path inside `canvas/` in its one spelling, or null (no dot part, no `..`, no `node_modules`) |
| `GitignoreFile`, `gitignoreRules(files)` | The folder's `.gitignore` files (`dir` relative to `canvas/`, `text` or null) as one matcher   |
| `ignored(rules, path, isDir)`            | Whether git's rules exclude the path or a folder above it                                      |
| `canvasEntries(raw, gitignores)`         | The listed entries a channel may see (files and folders only)                                  |
| `canvasReadable(path, gitignores)`       | Whether one file may be read (what `canvasEntries` would list)                                 |

### The egress allow-list (`egress.ts`)

Where a running canvas app may connect, on every host: an
allow-list of public unicast. Both hosts' egress proxies (the desktop's per-session proxy and the
box's) resolve a name once, ask `egressVerdict` about every address, and dial only the verdict's
`address`.

| Name                                                                                    | What                                                                                                                                                             |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `egressVerdict(addresses, hostAddresses)`                                               | `{ ok: true, address }` (the one to dial) or `{ ok: false, reason, address }`; refused if any address isn't public or is the host's own (CIDRs)                  |
| `egressAllowed(addresses, hostAddresses)`                                               | `egressVerdict(...).ok`                                                                                                                                          |
| `ipPublic(address)`, `embeddedIpv4(address)`                                            | One address against the allow-list (IANA special-purpose registries; IPv6 only inside 2000::/3); the IPv4 in a mapped, compatible, NAT64, 6to4 or Teredo address |
| `egressName(raw)`, `egressTarget(host)`                                                 | A name the proxy may resolve (no `.local`, single-label or other private suffix, no numeric last label); a host as a literal address, a name, or refused         |
| `egressPortAllowed(port)`, `EGRESS_PORTS`, `EGRESS_LIMITS`                              | 80 and 443 only; 50 connections and 5 MB/s per session                                                                                                           |
| `EGRESS_REFUSED_V4`, `EGRESS_REFUSED_V6`, `EGRESS_GLOBAL_V6`, `EGRESS_REFUSED_SUFFIXES` | The tables                                                                                                                                                       |
| `ipBytes(raw)`, `parseCidr(raw)`, `dialAddress(raw)`                                    | The address reader                                                                                                                                               |

### The canvas tunnel (`canvas-tunnel.ts`)

A desktop's second socket, `wss …/local/canvas-tunnel`, opened with its device access token (the
device socket's door: no Origin, else 403; no valid token, 401). It carries a canvas app's HTTP
bytes between the API and the app's server on the Mac, in binary
frames shaped like the stream relay's chunks: `[kind u8][stream u32][seq u32][payload ≤ 64 KB]`.
Both ends use these rules.

| Name                                                                | What                                                                                                                                                                 |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CANVAS_TUNNEL_PATH`                                                | `/local/canvas-tunnel`                                                                                                                                               |
| `TUNNEL_LIMITS`                                                     | 64 KB a frame; credit 256 KB a stream, 4 MB a tunnel; 64 / 16 / 8 streams a tunnel / canvas / person; 2 and 4 MB/s up; idle 120 s; ping 30 s                         |
| `TUNNEL_HEADER_BYTES`, `TUNNEL_FRAME_MAX`, `TUNNEL_STREAM_MAX`      | 9, 9 + 64 KB, u32                                                                                                                                                    |
| `TUNNEL_FRAME_KINDS`, `TunnelFrame`, `UnknownTunnelFrame`           | `open` (API → Mac: a session id, no host or port), `data`, `credit` (u32), `end`, `reset` (a reason), `control` (API → Mac, stream 0: `restart` or `stop` a session) |
| `TUNNEL_RESET_REASONS`, `TUNNEL_CONTROL_VERBS`, `TUNNEL_SESSION_ID` | `no-server`, `not-yours`, `too-many`, `closed`; `restart`, `stop`; an `agent_session` id's shape                                                                     |
| `encodeTunnelFrame(frame)`, `readTunnelFrame(bytes)`                | Strict send (throws); tolerant receive (null for a malformed frame, `unknown` for a kind this build doesn't know)                                                    |
| `tunnelKindFrom(kind, 'api' \| 'mac')`                              | Whether that side may send the kind                                                                                                                                  |
| `nextTunnelSeq(n)`, `tunnelPayloads(bytes)`                         | `seq` counts each side's frames on one socket from 0 (u32, wrapping); bytes cut into 64 KB payloads                                                                  |
| `TunnelSendCredit`, `TunnelReceiveCredit`                           | The sender's book (nothing beyond credit; a stream starts at 0) and the receiver's (grants within 256 KB a stream, 4 MB a tunnel)                                    |

## Fixtures

```text
fixtures/1.0/up/<vendor>/*.json   frames a 1.0 device of that vendor sends (kept forever)
fixtures/1.0/down/*.json          frames a 1.0 server sends
fixtures/1.0/catalog.json         the catalog's ids and versions at 1.0 (versions only rise)
fixtures/1.1/                     what 1.1 adds: the quitting frame, tab_finish's outcome, its welcome
fixtures/1.2/                     what 1.2 adds: a tab's frame notification, the frames ask, its welcome
fixtures/1.3/                     what 1.3 adds: browser.view's calls and answers, its manifest and welcome
fixtures/1.4/                     what 1.4 adds: the agent session heartbeat, the pty.plan ask, its plan and refusal, its welcome
fixtures/1.5/                     what 1.5 adds: folder.read's calls, answers and refusals, its manifest and welcome
fixtures/1.6/                     what 1.6 adds: canvas.inputs' call, answer and refusal, its manifest and welcome
fixtures/future/                  frames from a newer side: unknown fields, frames and capabilities
```

## Adding a capability

Add the id to `CAPABILITY_IDS` and `CAPABILITIES` (`version: 1`), its tools under `tools/`, a
manifest fixture, and raise the protocol minor with a new `fixtures/1.N/` (its `catalog.json`
included). Never rename or reuse an id; a compatible change raises its `version`, an incompatible
one is a new id.

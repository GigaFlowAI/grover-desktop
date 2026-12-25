import AppKit
import Foundation
import MessagesKit
import SwiftUI

/// The wiring of MessagesKit to the Mac: the Keychain, the probes, the pinned Node, the control
/// socket with its peer check, and the part's two native windows.
final class Part: @unchecked Sendable {
  private let support = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Application Support/\(HostPolicy.supportFolder(PartBuild.current))/messages")
  private let log = PartLog(sink: FileLogSink(url: FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Logs/\(HostPolicy.supportFolder(PartBuild.current))/messages.log")))
  private var server: ControlServer?
  private var controller: PartController?

  private static func info(_ key: String) -> String? { Bundle.main.object(forInfoDictionaryKey: key) as? String }

  func start() async {
    log.log(.started)
    let version = Self.info("CFBundleShortVersionString") ?? "0.0.0"
    let v = ProcessInfo.processInfo.operatingSystemVersion
    let identity = PartIdentity(version: version, osVersion: "\(v.majorVersion).\(v.minorVersion)")
    let store = KeychainTokenStore()
    let http = URLSessionTransport()
    let core = ProcessCore(launcher: NodeCoreLauncher(), log: log)
    let excluded = ExcludedChatsFile(url: support.appendingPathComponent("excluded-chats.json"))

    // the host is the build's; without one (a dev build pointed off this Mac) nothing pairs.
    let host = HostPolicy.host(for: PartBuild.current, groverHost: Self.info("GroverHost")) ?? ""
    let pairing = PartPairing(
      host: host, http: http, store: store, confirm: AlertConfirm(), memory: DefaultsPersonMemory(),
      device: DeviceInfo(name: Host.current().localizedName ?? "Mac", osVersion: identity.osVersion, appVersion: version),
      log: log)
    let controller = PartController(.init(
      store: store, tokens: TokenManager(http: http, store: store, log: log), sockets: URLSessionSocketFactory(),
      clock: SystemClock(), walker: PermissionWalker(probe: MacPermissionProbe()), core: core,
      chats: { await core.chats() }, identity: identity, pairing: pairing, pause: DefaultsPause(),
      exiter: ProcessExiter(), automation: MacAutomationCheck(log: log),
      exclusions: ChatsWindow(file: excluded, log: log), log: log))
    self.controller = controller

    let requirement = ControlRequirement.string(
      build: PartBuild.current, teamID: Self.info("GroverTeamID"), devCertHash: Self.info("GroverDevCertHash"),
      localCertHash: Self.info("GroverCertHash"))
    let checker = MacPeerChecker(requirementText: requirement)
    // no requirement (a release with neither a team nor a pinned certificate, a dev
    // part without its certificate, or one that didn't parse): every peer is refused; said once
    // here, then `control_peer_refused`.
    if !checker.hasRequirement { log.log(.controlNoRequirement) }
    let server = ControlServer(
      path: FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(controlSocketPath(PartBuild.current)).path,
      checker: checker,
      dispatcher: ControlDispatcher(actions: controller, log: log), log: log)
    do { try server.start() } catch { log.log(.controlUnavailable) }
    self.server = server
    await controller.start()
  }
}

/// the part's own dialog before it pairs to someone new.
struct AlertConfirm: PairConfirm {
  func confirm(question: String) async -> Bool {
    await MainActor.run {
      NSApp.activate(ignoringOtherApps: true)
      let a = NSAlert()
      a.messageText = question
      a.informativeText = "Grover can then read your texts on this Mac and send the ones you approve."
      // Declining is the default: Return and Escape both press Don't Allow; Allow has no key
      // equivalent, so only a deliberate click allows.
      let allow = a.addButton(withTitle: "Allow")
      allow.keyEquivalent = ""
      let dont = a.addButton(withTitle: "Don't Allow")
      dont.keyEquivalent = "\r"
      let escape = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { e in
        guard e.keyCode == 53 else { return e }  // Escape
        NSApp.stopModal(withCode: .alertSecondButtonReturn)
        return nil
      }
      defer { if let escape { NSEvent.removeMonitor(escape) } }
      return a.runModal() == .alertFirstButtonReturn
    }
  }
}

struct DefaultsPersonMemory: PersonMemory {
  private let key = "lastPerson"
  func last() -> PairPerson? {
    UserDefaults.standard.data(forKey: key).flatMap { try? JSONDecoder().decode(PairPerson.self, from: $0) }
  }
  func remember(_ person: PairPerson) {
    UserDefaults.standard.set(try? JSONEncoder().encode(person), forKey: key)
  }
}

struct DefaultsPause: PauseStore {
  func load() -> Bool { UserDefaults.standard.bool(forKey: "paused") }
  func save(_ on: Bool) { UserDefaults.standard.set(on, forKey: "paused") }
}

/// `restart`: exit; launchd starts the login item again (after an app update).
struct ProcessExiter: Exiter {
  func exit() async { Foundation.exit(0) }
}

/// "Chats Grover never reads", the part's own small window. Chat names stay here.
struct ChatsWindow: ExclusionsWindow {
  let file: ExcludedChatsFile
  let log: PartLog

  func show(_ chats: [ChatChoice]?) async {
    await MainActor.run {
      let view = ChatsView(file: file, log: log, chats: Array((chats ?? []).prefix(40)),
                           note: chats == nil ? (file.isUnreadable()
                             ? "Grover can't read its list of chats to skip, so it reads no texts."
                             : "Grover can't list your chats yet. Check Full Disk Access.") : nil)
      let w = NSWindow(contentViewController: NSHostingController(rootView: view))
      w.title = "Chats Grover never reads"
      w.setContentSize(NSSize(width: 380, height: 460))
      w.isReleasedWhenClosed = false
      NSApp.activate(ignoringOtherApps: true)
      w.makeKeyAndOrderFront(nil)
    }
  }
}

struct ChatsView: View {
  let file: ExcludedChatsFile
  let log: PartLog
  @State var chats: [ChatChoice]
  let note: String?

  init(file: ExcludedChatsFile, log: PartLog, chats: [ChatChoice], note: String?) {
    self.file = file; self.log = log; _chats = State(initialValue: chats); self.note = note
  }

  var body: some View {
    VStack(alignment: .leading) {
      if let note { Text(note).padding() }
      List(chats) { c in
        Toggle(c.name, isOn: Binding(
          get: { c.excluded },
          set: { on in
            guard (try? file.set(c.id, excluded: on)) != nil else { return }
            log.log(on ? .chatExcluded : .chatIncluded)
            chats = chats.map { $0.id == c.id ? ChatChoice(id: c.id, name: c.name, excluded: on) : $0 }
          }))
      }
    }
  }
}

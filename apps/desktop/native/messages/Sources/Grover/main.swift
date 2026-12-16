import AppKit
import MessagesKit

// The Messages part's launcher. Started by launchd as the nested
// login item `LoginItems/Grover.app`, never by the browser part. `LSUIElement`: no Dock
// icon and no menu; the browser part's menu sends Pause and "Chats Grover never reads" over the
// control socket. Its only windows are its own pairing dialog and the chat list.

let app = NSApplication.shared
app.setActivationPolicy(.accessory)

let part = Part()
Task { await part.start() }
app.run()

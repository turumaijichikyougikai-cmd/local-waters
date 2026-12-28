import AppKit
import WebKit

final class AquariumWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }

    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 { // Escape
            NSApp.terminate(nil)
            return
        }
        super.keyDown(with: event)
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, WKScriptMessageHandler {
    private var window: AquariumWindow!
    private var webView: WKWebView!
    private var pinned = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        let urlStr: String
        if let idx = CommandLine.arguments.firstIndex(of: "--url"), idx + 1 < CommandLine.arguments.count {
            urlStr = CommandLine.arguments[idx + 1]
        } else if let plistURL = Bundle.main.object(forInfoDictionaryKey: "AquariumURL") as? String {
            urlStr = plistURL
        } else {
            urlStr = "http://127.0.0.1:18880/?screen=scotty"
        }

        let targetScreen = NSScreen.main ?? NSScreen.screens[0]
        let frame = targetScreen.frame

        let config = WKWebViewConfiguration()
        config.mediaTypesRequiringUserActionForPlayback = []
        config.userContentController.add(self, name: "aquariumHost")

        window = AquariumWindow(
            contentRect: frame,
            styleMask: [.borderless, .fullSizeContentView],
            backing: .buffered,
            defer: false,
            screen: targetScreen
        )
        window.title = "艦隊大水槽"
        window.backgroundColor = NSColor(red: 0.015, green: 0.08, blue: 0.14, alpha: 1.0)
        window.isOpaque = true
        window.hasShadow = false
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        window.setFrame(frame, display: true)

        webView = WKWebView(frame: NSRect(origin: .zero, size: frame.size), configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.setValue(false, forKey: "drawsBackground")
        window.contentView = webView

        setupMenu()

        if let url = URL(string: urlStr) {
            webView.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15))
        }

        NSApp.setActivationPolicy(.regular)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let action = body["action"] as? String else { return }
        switch action {
        case "quit":
            NSApp.terminate(nil)
        case "togglePin":
            pinned.toggle()
            window.level = pinned ? .floating : .normal
            webView.evaluateJavaScript("window.__setPinned && window.__setPinned(\(pinned ? "true" : "false"))", completionHandler: nil)
        default:
            break
        }
    }

    private func setupMenu() {
        let mainMenu = NSMenu()
        let appItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "艦隊大水槽を終了", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        mainMenu.addItem(appItem)
        NSApp.mainMenu = mainMenu
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()

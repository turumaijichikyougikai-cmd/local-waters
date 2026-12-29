import SwiftUI
import WebKit

/// The aquarium itself: the page of the Macs, filling the whole screen of the phone.
struct AquariumWebView: UIViewRepresentable {
    let model: AppModel
    let page: URL?

    static let deepWater = UIColor(red: 0.012, green: 0.075, blue: 0.125, alpha: 1)

    func makeCoordinator() -> Coordinator { Coordinator(model) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.userContentController.add(Relay(context.coordinator), name: "iosBridge")

        let web = WKWebView(frame: .zero, configuration: configuration)
        web.isOpaque = false
        web.backgroundColor = Self.deepWater
        web.underPageBackgroundColor = Self.deepWater
        web.scrollView.backgroundColor = Self.deepWater
        web.scrollView.isScrollEnabled = false
        web.scrollView.bounces = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.pinchGestureRecognizer?.isEnabled = false
        web.allowsLinkPreview = false
        web.navigationDelegate = context.coordinator
        web.isAccessibilityElement = true
        web.accessibilityLabel = "水中の景色"
        web.accessibilityHint = "狙いたい場所をタップしてキャストします"
        #if DEBUG
        if #available(iOS 16.4, *) { web.isInspectable = true }
        #endif
        context.coordinator.web = web
        model.evaluate = { [weak web] script in web?.evaluateJavaScript(script) { _, _ in } }
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        guard let page, context.coordinator.loaded != page else { return }
        context.coordinator.loaded = page
        web.load(URLRequest(url: page, cachePolicy: .reloadIgnoringLocalCacheData))
    }

    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        web.configuration.userContentController.removeAllScriptMessageHandlers()
    }

    @MainActor
    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        let model: AppModel
        weak var web: WKWebView?
        var loaded: URL?

        init(_ model: AppModel) { self.model = model }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.frameInfo.isMainFrame, let body = message.body as? [String: Any] else { return }
            model.receive(body)
        }
        // iOS may end the page's process to save memory.
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { model.reloadPage() }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            guard (error as NSError).code != NSURLErrorCancelled else { return }
            Task {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                model.reloadPage()
            }
        }
    }

    /// The content controller keeps its handlers alive; this one does not keep the coordinator alive.
    private final class Relay: NSObject, WKScriptMessageHandler {
        weak var target: WKScriptMessageHandler?
        init(_ target: WKScriptMessageHandler) { self.target = target }
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            target?.userContentController(controller, didReceive: message)
        }
    }
}

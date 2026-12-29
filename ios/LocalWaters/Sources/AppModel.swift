import AVFoundation
import CoreMotion
import Observation
import SwiftUI
import UIKit

enum LinkMode: String { case standalone, macSync }

/// Which monitor of the aquarium the phone looks at while it follows the Macs at home.
enum ScreenRole: String, CaseIterable, Identifiable {
    case auto, picard, scotty, spock
    var id: String { rawValue }
    var title: String {
        switch self {
        case .auto: "自動（向きに合わせる）"
        case .picard: "picard（縦画面）"
        case .scotty: "scotty（横画面）"
        case .spock: "spock（横画面）"
        }
    }
}

@MainActor @Observable
final class AppModel {
    enum Toast: Equatable {
        case brokeOff, escaped, miss
    }

    // MARK: What the views show
    private(set) var page: URL?
    private(set) var isReady = false
    private(set) var isOnline = false
    private(set) var failure: String?
    private(set) var habitat = Habitat(rawValue: UserDefaults.standard.string(forKey: "habitat") ?? "") ?? .iso
    private(set) var lighting = "day"
    private(set) var game = GameState()
    private(set) var isGameAvailable = true      // false: a Mac server that does not know the game yet
    private(set) var isReeling = false
    private(set) var records = CatchRecords()
    var trophy: Trophy?
    var toast: Toast?

    // MARK: Settings
    private(set) var linkMode = LinkMode(rawValue: UserDefaults.standard.string(forKey: "linkMode") ?? "") ?? .standalone
    private(set) var serverAddress = UserDefaults.standard.string(forKey: "serverAddress") ?? "http://192.168.1.10:18880"
    private(set) var role = ScreenRole(rawValue: UserDefaults.standard.string(forKey: "role") ?? "") ?? .auto
    var isAudioOn = UserDefaults.standard.object(forKey: "audioOn") as? Bool ?? true {
        didSet { UserDefaults.standard.set(isAudioOn, forKey: "audioOn"); callPage("setAudioEnabled(\(isAudioOn))") }
    }
    var volume = UserDefaults.standard.object(forKey: "volume") as? Double ?? 0.64 {
        didSet { UserDefaults.standard.set(volume, forKey: "volume"); callPage("setVolume(\(volume))") }
    }
    var isTiltOn = UserDefaults.standard.object(forKey: "tiltOn") as? Bool ?? true {
        didSet { UserDefaults.standard.set(isTiltOn, forKey: "tiltOn"); updateMotion() }
    }
    var isHapticsOn = UserDefaults.standard.object(forKey: "hapticsOn") as? Bool ?? true {
        didSet { UserDefaults.standard.set(isHapticsOn, forKey: "hapticsOn") }
    }

    // MARK: Plumbing
    @ObservationIgnored var evaluate: ((String) -> Void)?
    @ObservationIgnored private var port = 0
    @ObservationIgnored private var isLandscape = false
    @ObservationIgnored private var shownScreen = "picard"
    @ObservationIgnored private var lastCast = CGPoint(x: 0.45, y: 0.45)
    @ObservationIgnored private var tail: Task<Void, Never>?
    @ObservationIgnored private var dragTicks: Task<Void, Never>?
    @ObservationIgnored private var toastTimer: Task<Void, Never>?
    @ObservationIgnored private var loadWatchdog: Task<Void, Never>?
    @ObservationIgnored private var hasStarted = false
    @ObservationIgnored private var isAway = false
    @ObservationIgnored private let haptics = Haptics()
    @ObservationIgnored private let motion = CMMotionManager()
    @ObservationIgnored private var level: (x: Double, y: Double)?
    @ObservationIgnored private var sentTilt = (x: 0.0, y: 0.0)
    @ObservationIgnored private let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 4
        c.waitsForConnectivity = false
        return URLSession(configuration: c)
    }()

    var canFish: Bool { habitat.isFishable && isGameAvailable }

    // MARK: Life cycle

    func start() async {
        guard !hasStarted else { return }
        hasStarted = true
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [.mixWithOthers])
        try? AVAudioSession.sharedInstance().setActive(true)
        UIApplication.shared.isIdleTimerDisabled = true       // reeling is one long press, waiting is none at all
        await openAquarium()
        updateMotion()
    }

    func retry() {
        failure = nil
        Task { await openAquarium() }
    }

    /// Starts the engine, puts the player in it and only then loads the page, so nobody sees the fish being placed.
    private func openAquarium() async {
        failure = nil
        guard await startEngine() else {
            failure = "水槽エンジンを起動できませんでした。"
            return
        }
        if linkMode == .macSync {
            // Pre-flight check so an unreachable Mac server fails cleanly in <=4s instead of hanging forever.
            guard await fetch(serverAddress + "/api/meta") != nil else {
                isReady = false
                isOnline = false
                failure = "Mac サーバー（\(serverAddress)）に接続できませんでした。\n外出先からは Tailscale をオンにしてください。"
                return
            }
        }
        await joinGame(settingHabitat: linkMode == .standalone)
        loadPage()
        await refreshRecords()
    }

    func switchToStandalone() {
        loadWatchdog?.cancel()
        failure = nil
        connect(.standalone, address: serverAddress, role: role)
    }

    private func startEngine() async -> Bool {
        guard let web = Bundle.main.url(forResource: "web", withExtension: nil) else { return false }
        let state = URL.documentsDirectory.appending(path: "local_waters_state.json")
        let preferred = port > 0 ? port : 18881
        port = await Task.detached(priority: .userInitiated) {
            AquariumBridge.start(preferredPort: preferred, webDirectory: web.path, statePath: state.path)
        }.value
        return port > 0
    }

    private var localBase: String { "http://127.0.0.1:\(port)" }
    private var base: String { linkMode == .standalone ? localBase : serverAddress }

    private var wantedScreen: String {
        if linkMode == .macSync, role != .auto { return role.rawValue }
        return isLandscape ? "scotty" : "picard"
    }

    private func joinGame(settingHabitat: Bool) async {
        shownScreen = wantedScreen
        if settingHabitat { await send(["action": "habitat", "habitat": habitat.rawValue]) }
        let reply = await send(["action": "game_mode", "enabled": true, "screen": shownScreen])
        // Without an answer the stream will tell; "unknown action" comes from a server older than the game.
        if let reply { isGameAvailable = reply.isOK }
    }

    private func loadPage() {
        isReady = false
        failure = nil
        game = GameState()
        var parts = URLComponents(string: localBase + "/")
        parts?.queryItems = [
            .init(name: "ios", value: "1"), .init(name: "screen", value: shownScreen),
            .init(name: "mute", value: isAudioOn ? "0" : "1"),
            .init(name: "at", value: String(Int(Date().timeIntervalSince1970))),       // a new address loads anew
        ]
        if linkMode == .macSync { parts?.queryItems?.append(.init(name: "server", value: serverAddress)) }
        page = parts?.url
        startLoadWatchdog()
    }

    private func startLoadWatchdog() {
        loadWatchdog?.cancel()
        let mode = linkMode
        let target = serverAddress
        loadWatchdog = Task { [weak self] in
            try? await Task.sleep(for: .seconds(mode == .macSync ? 6 : 12))
            guard !Task.isCancelled, let self, !self.isReady else { return }
            self.failure = mode == .macSync
                ? "Mac サーバー（\(target)）からの応答がタイムアウトしました。\n外出先からは Tailscale をオンにしてください。"
                : "水槽の読み込みに時間がかかっています。もう一度お試しください。"
        }
    }

    func reloadPage() { loadPage() }

    func enterBackground() {
        isAway = true
        setReeling(false)
        motion.stopDeviceMotionUpdates()
        guard linkMode == .macSync, isGameAvailable else { return }
        // Hand the rod back to the aquarium at home.
        let task = UIApplication.shared.beginBackgroundTask()
        Task {
            await send(["action": "game_mode", "enabled": false])
            UIApplication.shared.endBackgroundTask(task)
        }
    }

    func enterForeground() {
        guard hasStarted, isAway else { return }
        isAway = false
        updateMotion()
        try? AVAudioSession.sharedInstance().setActive(true)
        Task {
            // While an app sleeps, iOS may take its listening socket away.
            if await fetch(localBase + "/api/meta") == nil {
                let old = port
                await Task.detached { AquariumBridge.stop() }.value
                guard await startEngine() else { failure = "水槽エンジンを再開できませんでした。"; return }
                await joinGame(settingHabitat: linkMode == .standalone)
                if port != old { return loadPage() }
            } else if linkMode == .macSync {
                await joinGame(settingHabitat: false)
            }
            callPage("resume()")
        }
    }

    // MARK: Settings that change the connection

    func connect(_ mode: LinkMode, address: String, role: ScreenRole) {
        let address = Self.normalized(address) ?? serverAddress
        let moved = mode != linkMode || (mode == .macSync && address != serverAddress)
        let turned = role != self.role
        guard moved || turned || address != serverAddress else { return }
        Task {
            if moved, linkMode == .macSync, isGameAvailable { await send(["action": "game_mode", "enabled": false]) }
            linkMode = mode
            serverAddress = address
            self.role = role
            let store = UserDefaults.standard
            store.set(mode.rawValue, forKey: "linkMode")
            store.set(address, forKey: "serverAddress")
            store.set(role.rawValue, forKey: "role")
            guard moved else { return followScreen() }
            isOnline = false
            isGameAvailable = true
            failure = nil
            records = CatchRecords()
            if mode == .macSync {
                isReady = false
                guard await fetch(address + "/api/meta") != nil else {
                    failure = "Mac サーバー（\(address)）に接続できませんでした。\n外出先からは Tailscale をオンにしてください。"
                    return
                }
            }
            await joinGame(settingHabitat: mode == .standalone)
            loadPage()
            await refreshRecords()
        }
    }

    static func normalized(_ text: String) -> String? {
        var text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.contains("://") { text = "http://" + text }
        while text.hasSuffix("/") { text.removeLast() }
        guard let url = URLComponents(string: text), ["http", "https"].contains(url.scheme), !(url.host ?? "").isEmpty else { return nil }
        return text
    }

    /// Asks an aquarium who it is, for the connection sheet.
    func probe(_ address: String) async -> String {
        guard let address = Self.normalized(address) else { return "URL の形式が正しくありません。" }
        guard let meta = await fetch(address + "/api/meta") else { return "応答がありません。同じネットワークか確認してください。" }
        let place = Habitat(rawValue: meta["habitat"] as? String ?? "")?.title ?? "不明"
        return meta["total_catches"] == nil ? "接続できました（表示中: \(place)）。釣りには Mac 側の更新が必要です。" : "接続できました（表示中: \(place)）。"
    }

    // MARK: Orientation

    func setLandscape(_ landscape: Bool) {
        isLandscape = landscape
        level = nil
        followScreen()
    }

    /// Looks at the monitor that suits the way the phone is held, but never while a line is out.
    private func followScreen() {
        guard page != nil, wantedScreen != shownScreen, !game.phase.isBusy else { return }
        shownScreen = wantedScreen
        let screen = shownScreen
        Task {
            if isGameAvailable { await send(["action": "game_mode", "enabled": true, "screen": screen]) }
            callPage("setScreen('\(screen)')")
        }
    }

    // MARK: Actions

    func choose(_ next: Habitat) {
        guard next != habitat, !game.phase.isBusy || game.phase == .waiting || game.phase == .casting else { return }
        haptics.select(isHapticsOn)
        toast = nil
        habitat = next
        UserDefaults.standard.set(next.rawValue, forKey: "habitat")
        Task { await send(["action": "habitat", "habitat": next.rawValue]) }
    }

    func setLighting(_ value: String) {
        lighting = value
        Task { await send(["action": "lighting", "lighting": value]) }
    }

    func cast(at point: CGPoint? = nil) {
        guard canFish, !game.phase.isBusy, trophy == nil else { return }
        if let point { lastCast = point }
        toast = nil
        let payload: [String: Any] = ["action": "game_cast", "nx": lastCast.x, "ny": lastCast.y]
        Task {
            guard let reply = await send(payload), !reply.isOK else { return }
            // The aquarium at home takes the rod back when nobody has played for a while.
            guard reply.error == "game mode is off" else { return }
            await send(["action": "game_mode", "enabled": true, "screen": shownScreen])
            await send(payload)
        }
    }

    func setHook() {
        guard game.phase == .bite else { return }
        haptics.hit(.heavy, 1, isHapticsOn)
        Task { await send(["action": "game_hookset"]) }
    }

    func setReeling(_ on: Bool) {
        let on = on && game.phase == .fighting
        guard on != isReeling else { return }
        isReeling = on
        Task { await send(["action": "game_reel", "reeling": on]) }
    }

    func setDrag(_ value: Double) {
        haptics.select(isHapticsOn)
        Task { await send(["action": "game_drag", "drag": value]) }
    }

    /// Winds the line in, or lets the landed fish go.
    func retrieve() {
        trophy = nil
        toast = nil
        haptics.hit(.soft, 0.7, isHapticsOn)
        Task { await send(["action": "game_cancel"]) }
    }

    func feed(_ food: String? = nil, at world: CGPoint? = nil) {
        haptics.hit(.soft, 0.6, isHapticsOn)
        var payload: [String: Any] = habitat == .amazon ? ["action": "feed_type", "food": food ?? feedMode] : ["action": "feed"]
        let at = world ?? feedingSpot
        payload["x"] = at.x
        payload["y"] = at.y
        Task { await send(payload) }
    }

    func care(_ action: String) async -> [String: Any]? {
        haptics.hit(.light, 0.8, isHapticsOn)
        return await send(["action": action])?.json["raising"] as? [String: Any]
    }
    func raising() async -> [String: Any]? {
        let raising = await fetch(base + "/api/meta")?["raising"] as? [String: Any]
        if let mode = (raising?["tank"] as? [String: Any])?["feed_mode"] as? String { feedMode = mode }
        return raising
    }
    @ObservationIgnored private var feedMode = "pellet"
    @ObservationIgnored private var feedingSpot = CGPoint(x: 3700, y: 330)

    private func refreshRecords() async {
        guard let reply = await send(["action": "game_records"]), reply.isOK, let next = CatchRecords(reply.json) else { return }
        records = next
    }

    // MARK: Messages from the page

    func receive(_ message: [String: Any]) {
        switch message["type"] as? String {
        case "ready":
            loadWatchdog?.cancel()
            failure = nil
            isReady = true
            callPage("setVolume(\(volume))")
            callPage("setAudioEnabled(\(isAudioOn))")
        case "online":
            isOnline = message["on"] as? Bool ?? false
        case "meta":
            isOnline = true
            if let raw = message["habitat"] as? String, let next = Habitat(rawValue: raw) { habitat = next }
            lighting = message["lighting"] as? String ?? lighting
            isGameAvailable = message.number("total", -1) >= 0
            if let v = message["view"] as? [String: Any] {
                feedingSpot = CGPoint(x: v.number("x") + v.number("w") * 0.43, y: v.number("y") + v.number("h") * 0.17)
            }
        case "game":
            update(to: (message["game"] as? [String: Any]).flatMap(GameState.init) ?? GameState())
        case "fishing":
            feel(message["kind"] as? String ?? "")
        case "canvas_tap":
            tap(message)
        default: break
        }
    }

    private func tap(_ m: [String: Any]) {
        let world = CGPoint(x: m.number("wx"), y: m.number("wy"))
        if habitat == .amazon, m["puffer"] as? Bool == true {
            haptics.hit(.rigid, 0.7, isHapticsOn)
            Task { await send(["action": "puff", "x": world.x, "y": world.y]) }
        } else if !canFish {
            feed(at: world)
        } else if game.phase == .bite {
            setHook()
        } else {
            cast(at: CGPoint(x: m.number("nx"), y: m.number("ny")))
        }
    }

    private func update(to next: GameState) {
        let old = game
        guard next != old else { return }
        game = next
        if next.isRunning, !old.isRunning, next.phase == .fighting { haptics.hit(.medium, 1, isHapticsOn) }
        guard next.phase != old.phase else { return }
        if next.phase != .fighting { isReeling = false }
        switch next.phase {
        case .bite:
            haptics.notify(.warning, isHapticsOn)
            callPage("playBiteAlert()")
        case .fighting:
            startDragTicks()
        case .landed:
            haptics.notify(.success, isHapticsOn)
            callPage("playCatchFanfare()")
            withAnimation(.spring(duration: 0.5, bounce: 0.2)) {
                trophy = Trophy(species: next.species, name: next.name, rank: next.rank, cm: next.cm, kg: next.kg, isRecord: next.isRecord)
            }
            Task { await refreshRecords() }
        case .brokeOff: haptics.notify(.error, isHapticsOn); show(.brokeOff)
        case .escaped: haptics.notify(.error, isHapticsOn); show(.escaped)
        case .miss: haptics.hit(.soft, 1, isHapticsOn); show(.miss)
        case .idle: followScreen()
        case .casting, .waiting: break
        }
    }

    func show(_ next: Toast) {
        withAnimation(.snappy) { toast = next }
        toastTimer?.cancel()
        toastTimer = Task {
            try? await Task.sleep(for: .seconds(4.5))
            guard !Task.isCancelled else { return }
            withAnimation(.snappy) { toast = nil }
        }
    }

    // MARK: Touch and sound

    private func feel(_ kind: String) {
        switch kind {
        case "splash", "fly_cast": haptics.hit(.soft, 0.9, isHapticsOn)
        case "struggle" where game.phase == .fighting: haptics.hit(.light, 0.6, isHapticsOn)
        case "mosasaurus_strike": haptics.hit(.heavy, 1, isHapticsOn)
        default: break
        }
    }

    /// The pawl of the reel: ticks while line runs out or comes in, faster and sharper as the tension grows.
    private func startDragTicks() {
        dragTicks?.cancel()
        dragTicks = Task {
            while !Task.isCancelled, game.phase == .fighting {
                let t = game.tension
                if game.isRunning || isReeling {
                    haptics.hit(game.isRunning ? .rigid : .light, 0.25 + 0.75 * t, isHapticsOn)
                    callPage("playDragClick(\(t))")
                }
                try? await Task.sleep(for: .milliseconds(Int((game.isRunning ? 105 : 150) - 55 * t)))
            }
        }
    }

    private func updateMotion() {
        motion.stopDeviceMotionUpdates()
        level = nil
        sentTilt = (0, 0)
        callPage("setGyroTilt(0,0)")
        guard isTiltOn, !isAway, motion.isDeviceMotionAvailable, !UIAccessibility.isReduceMotionEnabled else { return }
        motion.deviceMotionUpdateInterval = 1.0 / 30
        motion.startDeviceMotionUpdates(to: .main) { [weak self] data, _ in
            guard let data else { return }
            MainActor.assumeIsolated { self?.tilt(data.gravity) }
        }
    }

    /// The way the phone is usually held counts as level; only what departs from it moves the scene.
    private func tilt(_ g: CMAcceleration) {
        let orientation = UIApplication.shared.connectedScenes.lazy.compactMap { $0 as? UIWindowScene }.first?.interfaceOrientation ?? .portrait
        let across: Double = switch orientation {
        case .landscapeLeft: g.y
        case .landscapeRight: -g.y
        case .portraitUpsideDown: -g.x
        default: g.x
        }
        let now = (x: across, y: g.z)
        guard let rest = level else { level = now; return }
        level = (rest.x + (now.x - rest.x) * 0.012, rest.y + (now.y - rest.y) * 0.012)
        let clamp = { (v: Double) in max(-0.12, min(0.12, v * 0.32)) }
        let next = (x: clamp(now.x - rest.x), y: clamp(now.y - rest.y))
        guard isReady, abs(next.x - sentTilt.x) + abs(next.y - sentTilt.y) > 0.002 else { return }
        sentTilt = next
        callPage(String(format: "setGyroTilt(%.4f,%.4f)", locale: Locale(identifier: "en_US_POSIX"), next.x, next.y))
    }

    // MARK: Network

    struct Reply {
        let status: Int
        let json: [String: Any]
        var isOK: Bool { status == 200 }
        var error: String { json["error"] as? String ?? "" }
    }

    /// One request after the other: letting go of the reel must never overtake pressing it.
    @discardableResult
    private func send(_ payload: [String: Any]) async -> Reply? {
        let previous = tail, target = base
        let task = Task { () -> Reply? in
            await previous?.value
            return await post(payload, to: target)
        }
        tail = Task { _ = await task.value }
        return await task.value
    }

    private func post(_ payload: [String: Any], to base: String) async -> Reply? {
        guard let url = URL(string: base + "/api/action"), let body = try? JSONSerialization.data(withJSONObject: payload) else { return nil }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        guard let (data, response) = try? await session.data(for: request) else { return nil }
        return Reply(status: (response as? HTTPURLResponse)?.statusCode ?? 0,
                     json: (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:])
    }

    private func fetch(_ address: String) async -> [String: Any]? {
        guard let url = URL(string: address) else { return nil }
        var request = URLRequest(url: url)
        request.timeoutInterval = 2.5
        guard let (data, response) = try? await session.data(for: request), (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    private func callPage(_ call: String) { evaluate?("window.LocalWatersIOS?.\(call)") }
}

/// Generators are kept warm: a bite that is felt late is no bite.
@MainActor
final class Haptics {
    private var impacts: [UIImpactFeedbackGenerator.FeedbackStyle: UIImpactFeedbackGenerator] = [:]
    private let notification = UINotificationFeedbackGenerator()
    private let selection = UISelectionFeedbackGenerator()

    func hit(_ style: UIImpactFeedbackGenerator.FeedbackStyle, _ strength: Double, _ on: Bool) {
        guard on else { return }
        let g = impacts[style] ?? UIImpactFeedbackGenerator(style: style)
        impacts[style] = g
        g.impactOccurred(intensity: max(0, min(1, strength)))
        g.prepare()
    }
    func notify(_ type: UINotificationFeedbackGenerator.FeedbackType, _ on: Bool) {
        guard on else { return }
        notification.notificationOccurred(type)
        notification.prepare()
    }
    func select(_ on: Bool) { if on { selection.selectionChanged() } }
}

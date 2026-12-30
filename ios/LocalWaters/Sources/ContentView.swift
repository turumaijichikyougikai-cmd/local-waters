import SwiftUI

struct ContentView: View {
    @EnvironmentObject private var model: AppModel
    @State private var sheet: Sheet?

    enum Sheet: String, Identifiable { case log, connection, care; var id: String { rawValue } }

    var body: some View {
        GeometryReader { space in
            let isLandscape = space.size.width > space.size.height
            ZStack {
                AquariumWebView(model: model, page: model.page)
                    .ignoresSafeArea()
                    .accessibilityAction { model.game.phase == .bite ? model.setHook() : model.cast() }
                if !model.isReady { LoadingView(sheet: $sheet) }
                if model.isReady {
                    VStack(spacing: 0) {
                        TopBar(isLandscape: isLandscape, sheet: $sheet)
                        Spacer(minLength: 0)
                        BottomControls(isLandscape: isLandscape, sheet: $sheet)
                    }
                    .padding(.horizontal, isLandscape ? 8 : 14)
                    .padding(.top, 6)
                    .padding(.bottom, isLandscape ? 6 : 10)
                    .transition(.opacity)
                }
            }
            .animation(.easeOut(duration: 0.4), value: model.isReady)
            .onAppear { model.setLandscape(isLandscape) }
            .onChange(of: isLandscape) { now in model.setLandscape(now) }
        }
        .background(Color.deepWater.ignoresSafeArea())
        .hideHomeIndicator()
        .sheet(item: $sheet) { which in
            switch which {
            case .log: CatchLogSheet().environmentObject(model)
            case .connection: ConnectionSheet().environmentObject(model)
            case .care: CareSheet().environmentObject(model)
            }
        }
    }
}

private struct LoadingView: View {
    @EnvironmentObject private var model: AppModel
    @Binding var sheet: ContentView.Sheet?
    var body: some View {
        VStack(spacing: 16) {
            if let failure = model.failure {
                Image(systemName: "wifi.exclamationmark")
                    .font(.system(size: 38, weight: .semibold))
                    .foregroundStyle(Color.gold)
                Text(failure)
                    .font(.subheadline)
                    .foregroundStyle(.white.opacity(0.92))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 8)
                VStack(spacing: 10) {
                    if model.linkMode == .macSync {
                        Button("この iPhone 単体で遊ぶ") { model.switchToStandalone() }
                            .font(.headline)
                            .foregroundStyle(.black.opacity(0.88))
                            .frame(maxWidth: 260)
                            .padding(.vertical, 13)
                            .background(Color.aqua, in: Capsule())
                            .buttonStyle(.plain)
                    }
                    HStack(spacing: 10) {
                        Button("もう一度試す") { model.retry() }.buttonStyle(GlassButtonStyle())
                        Button("接続先を変更") { sheet = .connection }.buttonStyle(GlassButtonStyle())
                    }
                }
                .padding(.top, 6)
            } else {
                ProgressView().controlSize(.large).tint(.aqua)
                Text(model.linkMode == .macSync ? "自宅 Mac に接続しています…" : "水槽に水を張っています…")
                    .foregroundStyle(.white.opacity(0.85))
                if model.linkMode == .macSync {
                    HStack(spacing: 10) {
                        Button("この iPhone に戻す") { model.switchToStandalone() }.buttonStyle(GlassButtonStyle())
                        Button("接続設定") { sheet = .connection }.buttonStyle(GlassButtonStyle())
                    }
                    .padding(.top, 8)
                }
            }
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(LinearGradient(colors: [Color(red: 0.03, green: 0.20, blue: 0.28), .deepWater], startPoint: .top, endPoint: .bottom).ignoresSafeArea())
    }
}

// MARK: - Top

private struct TopBar: View {
    @EnvironmentObject private var model: AppModel
    let isLandscape: Bool
    @Binding var sheet: ContentView.Sheet?

    /// From the bite to the trophy the player looks at the fish, not at menus.
    private var isQuiet: Bool { [.bite, .fighting, .landed].contains(model.game.phase) || model.trophy != nil }

    var body: some View {
        Group {
            if isLandscape {
                HStack(spacing: 10) { barContent }
            } else {
                VStack(spacing: 10) { barContent }
            }
        }
        .opacity(isQuiet ? 0 : 1)
        .allowsHitTesting(!isQuiet)
        .accessibilityHidden(isQuiet)
        .animation(.easeInOut(duration: 0.25), value: isQuiet)
    }

    @ViewBuilder
    private var barContent: some View {
        HabitatPills()
        HStack(spacing: 8) {
            if !isLandscape { ConnectionPill { sheet = .connection } }
            if !model.tideLabel.isEmpty, !model.habitat.isAquarium, model.habitat != .amazon {
                Button { model.cycleTide() } label: {
                    Text(model.tideLabel)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 11)
                        .frame(minHeight: 36)
                        .glass(Capsule(), interactive: true)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("潮汐 \(model.tideLabel)。タップで切替")
            }
            Spacer(minLength: 0)
            IconButton(symbol: "sparkles", label: model.isMermaidOn ? "人魚姫を見送る" : "人魚姫を呼ぶ", isDimmed: !model.isMermaidOn) {
                model.toggleMermaid()
            }
            IconButton(symbol: model.isAudioOn ? "speaker.wave.2.fill" : "speaker.slash.fill", label: model.isAudioOn ? "音を消す" : "音を出す") {
                model.isAudioOn.toggle()
            }
            IconButton(symbol: "book.fill", label: "釣果図鑑、\(model.records.total)匹", badge: model.records.total) { sheet = .log }
            if isLandscape {
                IconButton(symbol: model.linkMode == .standalone ? "iphone" : "desktopcomputer", label: "接続と設定", isDimmed: !model.isOnline) { sheet = .connection }
            }
        }
    }
}

private struct HabitatPills: View {
    @EnvironmentObject private var model: AppModel
    var body: some View {
        ScrollViewReader { reader in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 2) {
                    ForEach(Habitat.allCases) { place in
                        let isOn = place == model.habitat
                        Button { model.choose(place) } label: {
                            HStack(spacing: 5) {
                                if place.isAquarium {
                                    Image(systemName: "building.columns.fill").font(.caption2)
                                }
                                Text(place.title)
                                    .font(.subheadline.weight(isOn ? .bold : .medium))
                            }
                            .foregroundStyle(isOn ? Color.black.opacity(0.85) : .white)
                            .padding(.horizontal, 13)
                            .frame(minHeight: 36)
                            .background(isOn ? Color.aqua : (place.isAquarium ? Color.white.opacity(0.10) : .clear), in: Capsule())
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(isOn ? .isSelected : [])
                        .id(place)
                    }
                }
                .padding(.horizontal, 5)
            }
            .clipShape(Capsule())
            .glass(Capsule())
            .onAppear { reader.scrollTo(model.habitat, anchor: .center) }
            .onChange(of: model.habitat) { now in
                withAnimation(.easeOut(duration: 0.25)) { reader.scrollTo(now, anchor: .center) }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("水辺")
    }
}

private struct ConnectionPill: View {
    @EnvironmentObject private var model: AppModel
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 7) {
                Circle().fill(model.isOnline ? Color.calm : Color.gold).frame(width: 8, height: 8)
                Text(model.linkMode == .standalone ? "この iPhone" : model.isOnline ? "Mac 同期中" : "Mac に接続中…")
                    .font(.footnote.weight(.semibold))
                Image(systemName: "chevron.down").font(.caption2.weight(.bold)).opacity(0.7)
            }
            .foregroundStyle(.white)
            .padding(.horizontal, 14)
            .frame(minHeight: 44)
            .contentShape(Capsule())
            .glass(Capsule(), interactive: true)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("接続と設定")
    }
}

private struct IconButton: View {
    let symbol: String, label: String
    var badge = 0
    var isDimmed = false
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(.white.opacity(isDimmed ? 0.55 : 1))
                .symbolReplaceTransition()
                .frame(width: 44, height: 44)
                .contentShape(Circle())
                .glass(Circle(), interactive: true)
                .overlay(alignment: .topTrailing) {
                    if badge > 0 {
                        Text(badge > 999 ? "999+" : "\(badge)")
                            .font(.caption2.weight(.bold).monospacedDigit())
                            .foregroundStyle(.black.opacity(0.85))
                            .padding(.horizontal, 5)
                            .frame(minWidth: 18, minHeight: 18)
                            .background(Color.gold, in: Capsule())
                            .offset(x: 3, y: -3)
                    }
                }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

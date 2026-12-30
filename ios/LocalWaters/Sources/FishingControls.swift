import SwiftUI

/// What the thumb needs at this moment, and nothing else.
struct BottomControls: View {
    @EnvironmentObject private var model: AppModel
    let isLandscape: Bool
    @Binding var sheet: ContentView.Sheet?

    var body: some View {
        VStack(spacing: 12) {
            if let toast = model.toast { ToastBanner(toast: toast) }
            if let trophy = model.trophy {
                TrophyCard(trophy: trophy, isLandscape: isLandscape)
                    .frame(maxWidth: .infinity, alignment: isLandscape ? .trailing : .center)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            } else if !model.canFish {
                viewing
            } else {
                switch model.game.phase {
                case .casting, .waiting: waiting
                case .bite: HooksetButton().frame(maxWidth: .infinity, alignment: isLandscape ? .trailing : .center)
                case .fighting: FightPanel(isLandscape: isLandscape)
                case .landed: EmptyView()
                case .idle, .brokeOff, .escaped, .hookOut, .miss: if model.toast == nil { idle }
                }
            }
        }
        .animation(.easeOut(duration: 0.25), value: model.game.phase)
        .animation(.easeOut(duration: 0.25), value: model.canFish)
    }

    private var currentLureTitle: String {
        if let opt = LureOption(rawValue: model.activeLure) { return opt.shortTitle }
        return model.habitat.tackle
    }

    private var idle: some View {
        VStack(spacing: 8) {
            if model.availableLures.count > 1 {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 4) {
                        ForEach(model.availableLures) { lure in
                            let isOn = lure.rawValue == model.activeLure
                            Button { model.selectLure(lure) } label: {
                                Text(lure.shortTitle)
                                    .font(.caption.weight(isOn ? .bold : .medium))
                                    .foregroundStyle(isOn ? Color.black.opacity(0.86) : .white)
                                    .padding(.horizontal, 12)
                                    .frame(minHeight: 32)
                                    .background(isOn ? Color.white.opacity(0.92) : .clear, in: Capsule())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(4)
                }
                .clipShape(Capsule())
                .glass(Capsule())
            }
            adaptive {
                Text("水面の狙いたい場所をタップしてキャスト")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 16)
                    .frame(minHeight: 38)
                    .glass(Capsule())
                    .allowsHitTesting(false)
                HStack(spacing: 8) {
                    if model.habitat == .cretaceous {
                        Button { model.mosasaurusHunt() } label: { Label("急襲", systemImage: "bolt.fill") }
                            .buttonStyle(GlassButtonStyle(tint: Color.gold.opacity(0.88), foreground: .black.opacity(0.85)))
                    }
                    Button { model.cast() } label: { Label("\(currentLureTitle)をキャスト", systemImage: "scope") }
                        .buttonStyle(GlassButtonStyle(tint: Color.aqua.opacity(0.85), foreground: .black.opacity(0.85)))
                }
            }
        }
    }

    private var waiting: some View {
        adaptive {
            HStack(spacing: 9) {
                ProgressView().controlSize(.small).tint(.white)
                Text(model.game.phase == .casting ? "キャスト中…" : "アタリを待っています…").font(.subheadline.weight(.semibold))
            }
            .foregroundStyle(.white)
            .padding(.horizontal, 18)
            .frame(minHeight: 50)
            .glass(Capsule())
            .allowsHitTesting(false)
            Button("回収") { model.retrieve() }.buttonStyle(GlassButtonStyle())
        }
    }

    @ViewBuilder
    private var viewing: some View {
        if model.habitat.isFishable {
            Text("この Mac の水槽は釣りに未対応です。Mac 側を更新すると遊べます。")
                .font(.footnote.weight(.medium)).foregroundStyle(.white)
                .padding(.horizontal, 18).padding(.vertical, 12)
                .glass(RoundedRectangle(cornerRadius: 22, style: .continuous))
        } else {
            HStack(spacing: 10) {
                if model.habitat.isAquarium {
                    Button { model.feedingShow() } label: { Label("給餌ショー", systemImage: "sparkles") }
                        .buttonStyle(GlassButtonStyle(tint: Color.aqua.opacity(0.88), foreground: .black.opacity(0.88)))
                }
                Button { model.feed() } label: { Label(model.habitat == .amazon ? "餌やり" : "撒き餌", systemImage: "drop.fill") }
                    .buttonStyle(GlassButtonStyle())
                if model.habitat == .amazon {
                    Button { sheet = .care } label: { Label("育成カルテ", systemImage: "heart.text.clipboard") }
                        .buttonStyle(GlassButtonStyle())
                }
            }
        }
    }

    @ViewBuilder
    private func adaptive<C: View>(@ViewBuilder _ content: () -> C) -> some View {
        Group {
            if isLandscape {
                HStack(spacing: 12) { content() }
            } else {
                VStack(spacing: 12) { content() }
            }
        }
        .transition(.opacity)
    }
}

// MARK: - Bite

private struct HooksetButton: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isPulsing = false

    var body: some View {
        Button { model.setHook() } label: {
            Text("アワセ！")
                .font(.system(size: 30, weight: .black, design: .rounded))
                .foregroundStyle(.black.opacity(0.85))
                .frame(width: 148, height: 148)
                .background(RadialGradient(colors: [Color(red: 1, green: 0.90, blue: 0.55), .gold], center: .center, startRadius: 4, endRadius: 84), in: Circle())
                .overlay {
                    Circle().inset(by: -9).stroke(.white.opacity(0.25), lineWidth: 7)
                    Circle().inset(by: -9)
                        .trim(from: 0, to: max(0, min(1, model.game.bite / GameState.biteWindow)))
                        .stroke(.white, style: StrokeStyle(lineWidth: 7, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                }
                .shadow(color: .gold.opacity(isPulsing ? 0.95 : 0.45), radius: isPulsing ? 34 : 14)
                .scaleEffect(isPulsing ? 1.05 : 1)
        }
        .buttonStyle(.plain)
        .padding(16)
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(.easeInOut(duration: 0.24).repeatForever(autoreverses: true)) { isPulsing = true }
        }
        .transition(.scale(scale: 0.6).combined(with: .opacity))
        .accessibilityLabel("アワセ")
        .accessibilityHint("魚が掛かりました。すぐに押してください")
    }
}

// MARK: - Fight

private struct FightPanel: View {
    let isLandscape: Bool

    var body: some View {
        Group {
            if isLandscape {
                HStack(alignment: .bottom, spacing: 14) {
                    VStack(spacing: 12) { FightGauges(); DragSelector() }
                        .padding(16)
                        .frame(maxWidth: 380)
                        .glass(RoundedRectangle(cornerRadius: 26, style: .continuous))
                    Spacer(minLength: 0)
                    ReelButton().frame(width: 200, height: 128)
                }
            } else {
                VStack(spacing: 14) {
                    FightGauges()
                    DragSelector()
                    ReelButton().frame(height: 96)
                }
                .padding(16)
                .frame(maxWidth: 520)
                .glass(RoundedRectangle(cornerRadius: 32, style: .continuous))
            }
        }
        .transition(.move(edge: .bottom).combined(with: .opacity))
    }
}

private struct FightGauges: View {
    @EnvironmentObject private var model: AppModel

    private var tensionColor: Color {
        let t = model.game.tension
        return t < 0.55 ? .calm : t < 0.80 ? .gold : .alarm
    }

    private func hookColor(_ spot: HookSpotInfo) -> Color {
        switch spot.tone {
        case .safe: .calm
        case .caution: .gold
        case .danger: .alarm
        }
    }

    var body: some View {
        let g = model.game
        VStack(spacing: 10) {
            HStack(spacing: 8) {
                Text(g.name).font(.headline).lineLimit(1).minimumScaleFactor(0.7)
                if let spot = g.hookSpot {
                    Text(spot.label)
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(.black.opacity(0.86))
                        .padding(.horizontal, 8)
                        .frame(minHeight: 22)
                        .background(hookColor(spot), in: Capsule())
                        .fixedSize()
                }
                Spacer(minLength: 4)
                Text(g.isRunning ? "走ってる！緩めて！" : "いまだ、巻け！")
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(g.isRunning ? .white : Color.calm)
                    .padding(.horizontal, 11)
                    .frame(minHeight: 28)
                    .background(g.isRunning ? Color.alarm.opacity(0.9) : .clear, in: Capsule())
                    .fixedSize()
            }
            .foregroundStyle(.white)
            Gauge(label: "テンション", value: g.tension, color: tensionColor, height: 16, limit: 0.80)
            if g.hookSpot != nil {
                Gauge(label: "ホールド", value: max(0, min(1, g.hold)), color: g.hold > 0.45 ? .calm : .alarm, height: 6)
            }
            Gauge(label: "取り込み", value: g.progress, color: .aqua, height: 8)
        }
    }

    private struct Gauge: View {
        let label: String
        let value: Double
        let color: Color
        let height: CGFloat
        var limit: Double?
        var body: some View {
            HStack(spacing: 10) {
                Text(label).font(.caption.weight(.semibold)).foregroundStyle(.white.opacity(0.9)).frame(width: 62, alignment: .leading)
                GeometryReader { space in
                    ZStack(alignment: .leading) {
                        Capsule().fill(.black.opacity(0.35))
                        Capsule().fill(color).frame(width: max(height, space.size.width * value))
                        if let limit {
                            Rectangle().fill(.white.opacity(0.75)).frame(width: 2).offset(x: space.size.width * limit)
                        }
                    }
                    .clipShape(Capsule())
                }
                .frame(height: height)
                .animation(.linear(duration: 0.06), value: value)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(label)
            .accessibilityValue("\(Int(value * 100))パーセント")
        }
    }
}

private struct DragSelector: View {
    @EnvironmentObject private var model: AppModel
    private let steps: [(String, Double)] = [("弱", 0.35), ("中", 0.55), ("強", 0.80)]

    var body: some View {
        let nearest = steps.min { abs($0.1 - model.game.drag) < abs($1.1 - model.game.drag) }?.0
        HStack(spacing: 10) {
            Text("ドラグ").font(.caption.weight(.semibold)).foregroundStyle(.white.opacity(0.9)).frame(width: 62, alignment: .leading)
            HStack(spacing: 2) {
                ForEach(steps, id: \.0) { name, value in
                    let isOn = name == nearest
                    Button { model.setDrag(value) } label: {
                        Text(name)
                            .font(.subheadline.weight(.bold))
                            .foregroundStyle(isOn ? Color.black.opacity(0.85) : .white)
                            .frame(maxWidth: .infinity, minHeight: 34)
                            .background(isOn ? Color.white.opacity(0.92) : .clear, in: Capsule())
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("ドラグ \(name)")
                    .accessibilityAddTraits(isOn ? .isSelected : [])
                }
            }
            .padding(.horizontal, 5)
            .background(.black.opacity(0.28), in: Capsule())
        }
    }
}

/// Held down to reel. The state of the gesture resets itself when a call or a system gesture takes the touch away.
private struct ReelButton: View {
    @EnvironmentObject private var model: AppModel
    @GestureState private var isDown = false

    var body: some View {
        let danger = isDown && model.game.tension > 0.80
        let shape = RoundedRectangle(cornerRadius: 26, style: .continuous)
        VStack(spacing: 3) {
            Text(isDown ? "巻いています" : "長押しで巻く").font(.title3.weight(.heavy))
            Text("REEL").font(.caption.weight(.bold)).tracking(3).opacity(0.65)
        }
        .foregroundStyle(.black.opacity(0.85))
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(danger ? Color.alarm : isDown ? .white : .aqua, in: shape)
        .scaleEffect(isDown ? 0.97 : 1)
        .animation(.easeOut(duration: 0.12), value: isDown)
        .contentShape(shape)
        .gesture(DragGesture(minimumDistance: 0).updating($isDown) { _, down, _ in down = true })
        .onChange(of: isDown) { down in model.setReeling(down) }
        .onDisappear { model.setReeling(false) }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(model.isReeling ? "リールを止める" : "リールを巻く")
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { model.setReeling(!model.isReeling) }
    }
}

// MARK: - Results

private struct TrophyCard: View {
    @EnvironmentObject private var model: AppModel
    let trophy: Trophy
    let isLandscape: Bool

    var body: some View {
        VStack(spacing: 14) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 4) {
                    if trophy.isRecord {
                        Text("NEW RECORD!").font(.caption.weight(.heavy)).tracking(1.2).foregroundStyle(Color.gold)
                    }
                    Text(trophy.name).font(.title2.weight(.bold)).lineLimit(2).minimumScaleFactor(0.7)
                }
                Spacer(minLength: 12)
                RankBadge(rank: trophy.rank, size: 56)
            }
            HStack(alignment: .firstTextBaseline, spacing: 22) {
                measure(SizeText.length(trophy.cm), "cm")
                measure(SizeText.weight(trophy.kg), "kg")
                Spacer(minLength: 0)
            }
            Button("リリースして次へ") { model.retrieve() }
                .buttonStyle(WideButtonStyle())
        }
        .foregroundStyle(.white)
        .padding(20)
        .frame(maxWidth: isLandscape ? 340 : 460)
        .glass(RoundedRectangle(cornerRadius: 32, style: .continuous), tint: Color.deepWater.opacity(0.62))
        .accessibilityAddTraits(.isModal)
    }

    private func measure(_ value: String, _ unit: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 3) {
            Text(value).font(.system(size: 38, weight: .heavy, design: .rounded).monospacedDigit()).lineLimit(1).minimumScaleFactor(0.6)
            Text(unit).font(.headline).opacity(0.75)
        }
        .accessibilityElement(children: .combine)
    }

    private struct WideButtonStyle: ButtonStyle {
        func makeBody(configuration: Configuration) -> some View {
            configuration.label
                .font(.headline)
                .foregroundStyle(.black.opacity(0.85))
                .frame(maxWidth: .infinity, minHeight: 52)
                .background(Color.aqua.opacity(configuration.isPressed ? 0.7 : 1), in: Capsule())
                .contentShape(Capsule())
        }
    }
}

private struct ToastBanner: View {
    @EnvironmentObject private var model: AppModel
    let toast: AppModel.Toast

    private var text: String {
        switch toast {
        case .brokeOff: "ラインブレイク！"
        case .escaped: "バレてしまった…"
        case .hookOut(let spot): spot.map { "ハリ外れ（\($0.label)）" } ?? "口切れ・ハリ外れ！"
        case .miss: "アワセ遅れ…"
        }
    }
    private var advice: String {
        switch toast {
        case .brokeOff: "走っている間は指を離してください"
        case .escaped: "糸が緩みきる前に巻いてください"
        case .hookOut(let spot): spot?.advice ?? "強引な巻き上げとテンション抜けに注意"
        case .miss: "光ったらすぐにアワセ"
        }
    }

    var body: some View {
        HStack(spacing: 14) {
            VStack(alignment: .leading, spacing: 2) {
                Text(text).font(.headline)
                Text(advice).font(.caption).opacity(0.85)
            }
            .foregroundStyle(.white)
            if model.canFish {
                Spacer(minLength: 0)
                Button("もう一度キャスト") { model.cast() }
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(.black.opacity(0.85))
                    .padding(.horizontal, 15)
                    .frame(minHeight: 44)
                    .background(Color.aqua, in: Capsule())
                    .fixedSize()
                    .buttonStyle(.plain)
            }
        }
        .padding(.leading, 20)
        .padding(.trailing, 10)
        .padding(.vertical, 9)
        .frame(maxWidth: 440)
        .glass(RoundedRectangle(cornerRadius: 30, style: .continuous), tint: Color.deepWater.opacity(0.58))
        .transition(.move(edge: .bottom).combined(with: .opacity))
    }
}

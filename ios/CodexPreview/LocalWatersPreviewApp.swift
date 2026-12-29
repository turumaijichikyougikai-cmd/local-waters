// Pure SwiftUI interactive preview for Codex Cloud (iOS WebAssembly live preview — no Xcode/C++ required).
// Tweak the Liquid Glass Fishing HUD, tension meter, hookset pulse, drag buttons, or trophy card directly
// from ChatGPT iOS -> Codex -> Cloud, then apply your changes to ios/LocalWaters/Sources/!
import SwiftUI

enum PreviewHabitat: String, CaseIterable, Identifiable {
    case iso = "荒磯", genryu = "源流", kushiro = "釧路", mangrove = "紅樹林", kelp = "昆布森", reef = "珊瑚", cretaceous = "白亜紀", night = "夜の海", trench = "熱水", arctic = "北極"
    var id: String { rawValue }
    var lureLabel: String {
        switch self {
        case .iso: return "活きアオリイカをキャスト"
        case .genryu: return "ドライフライをキャスト"
        case .kushiro: return "ストリーマーをキャスト"
        case .mangrove: return "汽水ストリーマーをキャスト"
        case .kelp: return "ケルプジグをキャスト"
        case .reef: return "珊瑚ルアーをキャスト"
        case .cretaceous: return "古代ルアーをキャスト"
        case .night: return "夜光ルアーをキャスト"
        case .trench: return "深海ジグをキャスト"
        case .arctic: return "氷海ルアーをキャスト"
        }
    }
    var colors: [Color] {
        switch self {
        case .iso: return [Color(red: 0.05, green: 0.24, blue: 0.36), Color(red: 0.02, green: 0.10, blue: 0.18)]
        case .genryu: return [Color(red: 0.08, green: 0.36, blue: 0.34), Color(red: 0.04, green: 0.18, blue: 0.16)]
        case .kushiro: return [Color(red: 0.10, green: 0.31, blue: 0.26), Color(red: 0.05, green: 0.16, blue: 0.14)]
        case .mangrove: return [Color(red: 0.13, green: 0.30, blue: 0.20), Color(red: 0.05, green: 0.13, blue: 0.09)]
        case .kelp: return [Color(red: 0.06, green: 0.32, blue: 0.30), Color(red: 0.02, green: 0.12, blue: 0.14)]
        case .reef: return [Color(red: 0.06, green: 0.38, blue: 0.56), Color(red: 0.03, green: 0.18, blue: 0.32)]
        case .cretaceous: return [Color(red: 0.05, green: 0.34, blue: 0.35), Color(red: 0.02, green: 0.14, blue: 0.18)]
        case .night: return [Color(red: 0.03, green: 0.11, blue: 0.24), Color(red: 0.01, green: 0.03, blue: 0.09)]
        case .trench: return [Color(red: 0.04, green: 0.07, blue: 0.15), Color(red: 0.08, green: 0.03, blue: 0.03)]
        case .arctic: return [Color(red: 0.08, green: 0.36, blue: 0.50), Color(red: 0.02, green: 0.14, blue: 0.24)]
        }
    }
    var sampleFish: (name: String, cm: Double, kg: Double, rank: String) {
        switch self {
        case .iso: return ("クエ", 98.4, 16.8, "S")
        case .genryu: return ("尺イワナ", 36.2, 0.54, "A")
        case .kushiro: return ("イトウ", 104.5, 11.2, "SSS")
        case .mangrove: return ("アカメ", 112.0, 16.5, "SS")
        case .kelp: return ("シロザケ", 78.5, 5.4, "S")
        case .reef: return ("ギンガメアジ", 54.0, 2.85, "B")
        case .cretaceous: return ("シファクティヌス", 245.0, 92.0, "SSS")
        case .night: return ("チョウチンアンコウ", 52.0, 4.2, "SS")
        case .trench: return ("ノコギリザメ", 128.0, 12.1, "SS")
        case .arctic: return ("ベニザケ", 72.0, 4.8, "SS")
        }
    }
}

enum PreviewPhase { case idle, waiting, bite, fighting, landed }

struct LocalWatersCodexPreviewView: View {
    @State private var habitat: PreviewHabitat = .iso
    @State private var phase: PreviewPhase = .idle
    @State private var tension: Double = 0.28
    @State private var progress: Double = 0.24
    @State private var dragLevel: Int = 1 // 0 弱, 1 中, 2 強
    @State private var isReeling = false
    @State private var fishRunning = false
    @State private var catches = 1
    @State private var bitePulse = false

    private let dragLabels = ["弱", "中", "強"]
    private let timer = Timer.publish(every: 0.08, on: .main, in: .common).autoconnect()

    var body: some View {
        ZStack {
            LinearGradient(colors: habitat.colors, startPoint: .top, endPoint: .bottom)
                .ignoresSafeArea()
                .onTapGesture {
                    if phase == .idle { startCast() }
                    else if phase == .bite { startFight() }
                }

            VStack {
                topBar
                Spacer()
                bottomHUD
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
        }
        .preferredColorScheme(.dark)
        .onReceive(timer) { _ in tick() }
    }

    private var topBar: some View {
        VStack(spacing: 10) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(PreviewHabitat.allCases) { h in
                        Button(h.rawValue) {
                            habitat = h
                            phase = .idle
                        }
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(habitat == h ? .black : .white.opacity(0.9))
                        .padding(.horizontal, 14)
                        .padding(.vertical, 7)
                        .background(habitat == h ? Color.cyan : Color.clear, in: Capsule())
                    }
                }
                .padding(4)
            }
            .background(.ultraThinMaterial, in: Capsule())

            HStack {
                Label("Codex プレビュー", systemImage: "iphone")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 7)
                    .background(.ultraThinMaterial, in: Capsule())
                Spacer()
                Label("\(catches)匹", systemImage: "book.fill")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 7)
                    .background(.ultraThinMaterial, in: Capsule())
            }
        }
    }

    @ViewBuilder
    private var bottomHUD: some View {
        switch phase {
        case .idle:
            VStack(spacing: 10) {
                Text("水面の狙いたい場所をタップしてキャスト")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.white.opacity(0.9))
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(.ultraThinMaterial, in: Capsule())

                Button { startCast() } label: {
                    Label(habitat.lureLabel, systemImage: "scope")
                        .font(.headline)
                        .foregroundStyle(.black)
                        .padding(.horizontal, 24)
                        .padding(.vertical, 14)
                        .background(Color.cyan, in: Capsule())
                }
            }
        case .waiting:
            VStack(spacing: 10) {
                HStack(spacing: 8) {
                    ProgressView().tint(.white)
                    Text("アタリを待っています…")
                        .font(.subheadline.weight(.semibold))
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 10)
                .background(.ultraThinMaterial, in: Capsule())

                Button("回収") { phase = .idle }
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 20)
                    .padding(.vertical, 10)
                    .background(.ultraThinMaterial, in: Capsule())
            }
        case .bite:
            Button { startFight() } label: {
                ZStack {
                    Circle()
                        .fill(LinearGradient(colors: [.yellow, .orange], startPoint: .top, endPoint: .bottom))
                        .frame(width: 128, height: 128)
                        .scaleEffect(bitePulse ? 1.07 : 0.96)
                        .shadow(color: .orange.opacity(0.6), radius: 18)
                    Circle()
                        .stroke(.white, lineWidth: 5)
                        .frame(width: 140, height: 140)
                    Text("アワセ！")
                        .font(.title2.weight(.black))
                        .foregroundStyle(.black)
                }
            }
            .onAppear {
                withAnimation(.easeInOut(duration: 0.35).repeatForever(autoreverses: true)) {
                    bitePulse = true
                }
            }
        case .fighting:
            VStack(spacing: 12) {
                HStack {
                    Text(habitat.sampleFish.name)
                        .font(.headline)
                    Spacer()
                    Text(fishRunning ? "走ってる！緩めて！" : "いまだ、巻け！")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(fishRunning ? .orange : .cyan)
                }

                VStack(spacing: 6) {
                    gaugeRow(label: "テンション", value: tension, tint: tension > 0.78 ? .red : tension > 0.55 ? .orange : .green)
                    gaugeRow(label: "取り込み", value: progress, tint: .cyan)
                }

                HStack {
                    Text("ドラグ").font(.caption).foregroundStyle(.white.opacity(0.8))
                    Spacer()
                    HStack(spacing: 4) {
                        ForEach(0..<3, id: \.self) { idx in
                            Button(dragLabels[idx]) { dragLevel = idx }
                                .font(.caption.weight(.bold))
                                .foregroundStyle(dragLevel == idx ? .black : .white)
                                .padding(.horizontal, 16)
                                .padding(.vertical, 6)
                                .background(dragLevel == idx ? Color.white : Color.clear, in: Capsule())
                        }
                    }
                    .padding(3)
                    .background(.black.opacity(0.3), in: Capsule())
                }

                VStack(spacing: 2) {
                    Text("長押しで巻く").font(.headline.weight(.bold))
                    Text("REEL").font(.caption2.weight(.semibold))
                }
                .foregroundStyle(.black)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 16)
                .background(isReeling ? Color.white : Color.cyan, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                .gesture(
                    DragGesture(minimumDistance: 0)
                        .onChanged { _ in isReeling = true }
                        .onEnded { _ in isReeling = false }
                )
            }
            .padding(16)
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        case .landed:
            let f = habitat.sampleFish
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("NEW RECORD!").font(.caption.weight(.black)).foregroundStyle(.yellow)
                        Text(f.name).font(.title2.weight(.bold))
                    }
                    Spacer()
                    Text(f.rank)
                        .font(.title3.weight(.black))
                        .foregroundStyle(.black)
                        .frame(width: 48, height: 48)
                        .background(Color.cyan, in: Circle())
                }
                HStack(alignment: .firstTextBaseline, spacing: 18) {
                    Text(String(format: "%.1f cm", f.cm)).font(.title.weight(.bold))
                    Text(String(format: "%.2f kg", f.kg)).font(.title.weight(.bold))
                }
                Button {
                    phase = .idle
                } label: {
                    Text("リリースして次へ")
                        .font(.headline)
                        .foregroundStyle(.black)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 13)
                        .background(Color.cyan, in: Capsule())
                }
            }
            .padding(18)
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        }
    }

    private func gaugeRow(label: String, value: Double, tint: Color) -> some View {
        HStack(spacing: 10) {
            Text(label).font(.caption).foregroundStyle(.white.opacity(0.85)).frame(width: 64, alignment: .leading)
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(.black.opacity(0.35))
                    Capsule().fill(tint).frame(width: geo.size.width * min(1, max(0.03, value)))
                }
            }
            .frame(height: 10)
        }
    }

    private func startCast() {
        phase = .waiting
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.8) {
            if phase == .waiting { phase = .bite }
        }
    }

    private func startFight() {
        phase = .fighting
        tension = 0.30
        progress = 0.22
        isReeling = false
        fishRunning = false
    }

    private func tick() {
        guard phase == .fighting else { return }
        if Int.random(in: 0..<28) == 0 { fishRunning.toggle() }
        let dragMul = [0.65, 1.0, 1.38][dragLevel]
        if isReeling {
            tension = min(1.0, tension + (fishRunning ? 0.06 : 0.022) * dragMul)
            progress = min(1.0, progress + (fishRunning ? 0.008 : 0.032) * dragMul)
        } else {
            tension = max(0.05, tension - 0.04)
            if fishRunning { progress = max(0.08, progress - 0.012) }
        }
        if progress >= 1.0 {
            catches += 1
            phase = .landed
        }
    }
}

#Preview {
    LocalWatersCodexPreviewView()
}

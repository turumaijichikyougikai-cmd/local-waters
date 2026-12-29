import SwiftUI

extension Color {
    static let deepWater = Color(uiColor: AquariumWebView.deepWater)
    static let aqua = Color(red: 0.37, green: 0.89, blue: 1.0)
    static let gold = Color(red: 1.0, green: 0.76, blue: 0.28)
    static let calm = Color(red: 0.36, green: 0.88, blue: 0.62)
    static let alarm = Color(red: 1.0, green: 0.36, blue: 0.33)

    static func rank(_ rank: String) -> Color {
        switch rank {
        case "SSS": Color(red: 1.0, green: 0.52, blue: 0.86)
        case "S": .gold
        case "A": Color(red: 1.0, green: 0.58, blue: 0.38)
        case "B": .aqua
        default: Color(white: 0.82)
        }
    }
}

extension View {
    /// Liquid Glass where the system has it, a thin material before that. A little deep water in the glass
    /// keeps white text readable over a sunlit surface.
    @ViewBuilder
    func glass<S: Shape>(_ shape: S, tint: Color = Color.deepWater.opacity(0.42), interactive: Bool = false) -> some View {
        if #available(iOS 26.0, *) {
            glassEffect(.regular.tint(tint).interactive(interactive), in: shape)
        } else {
            background(tint, in: shape)
                .background(.ultraThinMaterial, in: shape)
                .overlay(shape.stroke(.white.opacity(0.22), lineWidth: 0.5))
        }
    }

    @ViewBuilder
    func hideHomeIndicator() -> some View {
        if #available(iOS 16.0, *) {
            persistentSystemOverlays(.hidden)
        } else {
            self
        }
    }

    @ViewBuilder
    func sheetDetents(mediumFirst: Bool = false) -> some View {
        if #available(iOS 16.0, *) {
            presentationDetents(mediumFirst ? [.medium, .large] : [.large, .medium])
        } else {
            self
        }
    }

    @ViewBuilder
    func symbolReplaceTransition() -> some View {
        if #available(iOS 17.0, *) {
            contentTransition(.symbolEffect(.replace))
        } else {
            self
        }
    }
}

/// A press that is felt by the eye as well.
struct GlassButtonStyle: ButtonStyle {
    var tint = Color.deepWater.opacity(0.42)
    var foreground = Color.white
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .foregroundStyle(foreground)
            .padding(.horizontal, 20)
            .frame(minHeight: 50)
            .contentShape(Capsule())
            .glass(Capsule(), tint: tint, interactive: true)
            .opacity(configuration.isPressed ? 0.75 : 1)
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.easeOut(duration: 0.15), value: configuration.isPressed)
    }
}

struct RankBadge: View {
    let rank: String
    var size: CGFloat = 30
    var body: some View {
        Text(rank)
            .font(.system(size: size * (rank.count > 1 ? 0.42 : 0.58), weight: .heavy, design: .rounded))
            .foregroundStyle(.black.opacity(0.82))
            .frame(width: size, height: size)
            .background(Color.rank(rank), in: Circle())
            .accessibilityLabel("ランク \(rank)")
    }
}

/// The photographs of the fish that come with the page, shrunk once and kept.
struct FishThumbnail: View {
    let species: String
    var isKnown = true
    @State private var image: UIImage?

    private static let cache = NSCache<NSString, UIImage>()

    var body: some View {
        ZStack {
            if let image {
                Image(uiImage: image).renderingMode(isKnown ? .original : .template).resizable().scaledToFit()
                    .foregroundStyle(.white.opacity(0.16))
            }
        }
        .accessibilityHidden(true)
        .task(id: species) { image = await Self.load(species) }
    }

    private static func load(_ species: String) async -> UIImage? {
        if let hit = cache.object(forKey: species as NSString) { return hit }
        guard let url = Bundle.main.url(forResource: species, withExtension: "png", subdirectory: "web/assets/fish"),
              let full = UIImage(contentsOfFile: url.path) else { return nil }
        let scale = min(1, 420 / max(full.size.width, full.size.height, 1))
        let small = await full.byPreparingThumbnail(ofSize: CGSize(width: full.size.width * scale, height: full.size.height * scale))
        if let small { cache.setObject(small, forKey: species as NSString) }
        return small
    }
}

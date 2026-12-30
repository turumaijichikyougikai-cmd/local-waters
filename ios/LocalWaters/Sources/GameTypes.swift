import Foundation

/// The 20 waters of the simulation: 14 in nature, then 6 great aquariums. Raw values are the keys of the server.
enum Habitat: String, CaseIterable, Identifiable {
    case genryu, kushiro, mangrove, amazon
    case iso, okiai, kelp, reef
    case ocean, night, arctic, antarctic, trench, cretaceous
    case churaumi, hakkeijima, kasai, kaiyukan, georgia, atlantis

    var id: String { rawValue }
    var title: String {
        switch self {
        case .genryu: "源流"
        case .kushiro: "釧路"
        case .mangrove: "紅樹林"
        case .amazon: "熱帯"
        case .iso: "荒磯"
        case .okiai: "沖磯"
        case .kelp: "昆布森"
        case .reef: "珊瑚"
        case .ocean: "巨鯨"
        case .night: "夜の海"
        case .arctic: "北極海"
        case .antarctic: "南氷洋"
        case .trench: "熱水"
        case .cretaceous: "白亜紀"
        case .churaumi: "美ら海"
        case .hakkeijima: "八景島"
        case .kasai: "葛西"
        case .kaiyukan: "海遊館"
        case .georgia: "ジョージア"
        case .atlantis: "アトランティス"
        }
    }
    /// SF Symbol shown beside the title (universal iOS 15.0+ symbols).
    var symbol: String {
        switch self {
        case .genryu: "triangle.lefthalf.filled"
        case .kushiro: "wind"
        case .mangrove: "tree.fill"
        case .amazon: "leaf.fill"
        case .iso: "waveform.path"
        case .okiai: "triangle.fill"
        case .kelp: "leaf.arrow.triangle.circlepath"
        case .reef: "fish.fill"
        case .ocean: "globe"
        case .night: "moon.stars.fill"
        case .arctic: "snowflake"
        case .antarctic: "thermometer.snowflake"
        case .trench: "flame.fill"
        case .cretaceous: "sparkles"
        case .churaumi: "sun.max.fill"
        case .hakkeijima: "circle.hexagongrid.fill"
        case .kasai: "arrow.triangle.2.circlepath"
        case .kaiyukan: "building.2.fill"
        case .georgia: "rectangle.inset.filled"
        case .atlantis: "building.columns.fill"
        }
    }
    var isAquarium: Bool {
        switch self {
        case .churaumi, .hakkeijima, .kasai, .kaiyukan, .georgia, .atlantis: true
        default: false
        }
    }
    /// Built entirely of polygons: the page never shows a photograph behind the animals.
    var isWorld3D: Bool { isAquarium || [.kelp, .okiai, .arctic, .antarctic].contains(self) }
    var isFishable: Bool { !isAquarium && ![.amazon, .ocean, .arctic, .antarctic].contains(self) }
    var tackle: String {
        switch self {
        case .iso: "活きアオリイカ"
        case .genryu: "ドライフライ"
        case .kushiro: "ストリーマー"
        case .mangrove: "汽水ストリーマー"
        case .kelp: "ケルプジグ"
        case .okiai: "活きアジ"
        case .reef: "ルアー"
        case .cretaceous: "太古のルアー"
        case .night: "夜光ルアー"
        case .trench: "深海ジグ"
        case .amazon, .ocean, .arctic, .antarctic, .churaumi, .hakkeijima, .kasai, .kaiyukan, .georgia, .atlantis: ""
        }
    }
    /// What can be caught here, in the order of the encyclopedia.
    var quarry: [Species] {
        switch self {
        case .iso: [.init("kue", "クエ"), .init("buri", "ブリ"), .init("kanpachi", "カンパチ"), .init("hiramasa", "ヒラマサ"),
                    .init("ishidai", "イシダイ"), .init("ishigakidai", "イシガキダイ"), .init("gure", "グレ（メジナ）"),
                    .init("aji", "マアジ"), .init("kasago", "カサゴ"), .init("suzuki", "スズキ"), .init("chinu", "チヌ（クロダイ）"),
                    .init("hirame", "ヒラメ"), .init("karei", "カレイ"), .init("kisu", "キス"), .init("bera", "ベラ"),
                    .init("bora", "ボラ"), .init("utsubo", "ウツボ"), .init("anago", "アナゴ"), .init("nekozame", "ネコザメ"),
                    .init("minokasago", "ミノカサゴ")]
        case .genryu: [.init("iwana", "イワナ"), .init("yamame", "ヤマメ"), .init("rainbow_trout", "ニジマス"),
                       .init("sakuramasu", "サクラマス"), .init("kawamasu", "カワマス"),
                       .init("brown_trout", "ブラウントラウト"), .init("unagi", "ウナギ")]
        case .kushiro: [.init("itou", "イトウ"), .init("amemasu", "アメマス"), .init("rainbow_trout", "ニジマス"),
                        .init("yamame", "ヤマメ"), .init("benizake", "ベニザケ"), .init("sake", "サケ"),
                        .init("sakuramasu", "サクラマス"), .init("brown_trout", "ブラウントラウト"), .init("unagi", "ウナギ")]
        case .reef: [.init("silver_jack", "ギンガメアジ"), .init("emperor_angel", "タテジマキンチャクダイ"),
                     .init("blue_tang", "ナンヨウハギ"), .init("moorish_idol", "ツノダシ"),
                     .init("harisenbon", "ハリセンボン"), .init("minokasago", "ミノカサゴ"),
                     .init("utsubo", "ウツボ"), .init("hammerhead", "シュモクザメ")]
        case .cretaceous: [.init("xiphactinus", "シファクティヌス"), .init("ichthyosaurus", "イクチオサウルス"), .init("ammonite", "巨大アンモナイト")]
        case .night: [.init("suzuki", "スズキ"), .init("hirame", "ヒラメ"), .init("anglerfish", "チョウチンアンコウ")]
        case .mangrove: [.init("barramundi", "アカメ（バラマンディ）"), .init("suzuki", "ヒラスズキ"),
                         .init("chinu", "ミナミクロダイ（チヌ）"), .init("bora", "ボラ"), .init("unagi", "オオウナギ")]
        case .kelp: [.init("suzuki", "スズキ"), .init("buri", "ブリ"), .init("aji", "マアジ"), .init("sake", "シロザケ"),
                     .init("benizake", "ベニザケ"), .init("sakuramasu", "サクラマス"), .init("kasago", "カサゴ"),
                     .init("karei", "マコガレイ"), .init("nekozame", "ネコザメ")]
        case .okiai: [.init("bluefin_tuna", "クロマグロ"), .init("buri", "ブリ"), .init("kanpachi", "カンパチ"),
                      .init("hiramasa", "ヒラマサ"), .init("ishidai", "イシダイ"), .init("ishigakidai", "イシガキダイ"),
                      .init("gure", "グレ（メジナ）"), .init("aji", "マアジ")]
        case .trench: [.init("anglerfish", "チョウチンアンコウ"), .init("sawshark", "ノコギリザメ"), .init("anago", "シンカイアナゴ")]
        case .amazon, .ocean, .arctic, .antarctic, .churaumi, .hakkeijima, .kasai, .kaiyukan, .georgia, .atlantis: []
        }
    }
    var defaultLures: [LureOption] {
        switch self {
        case .genryu: [.dryFly, .streamerFly]
        case .kushiro: [.streamerFly, .dryFly]
        case .mangrove: [.streamerFly, .fukase, .liveAji]
        case .iso: [.aoriika, .fukase, .ishidaiRig, .liveAji, .metalJig]
        case .okiai: [.liveAji, .metalJig, .fukase, .aoriika, .ishidaiRig]
        case .kelp: [.metalJig, .liveAji, .fukase]
        case .night: [.liveAji, .metalJig, .aoriika]
        case .reef: [.fukase, .metalJig]
        case .trench: [.metalJig, .aoriika]
        default: []
        }
    }
    /// Every species once; those that live in two rivers count for both.
    static let allSpecies: Set<String> = Set(allCases.flatMap(\.quarry).map(\.key))
}

typealias HabitatOption = Habitat

enum LureOption: String, CaseIterable, Identifiable {
    case liveAji = "live_aji"
    case fukase = "fukase"
    case metalJig = "metal_jig"
    case aoriika = "aoriika"
    case ishidaiRig = "ishidai_rig"
    case dryFly = "dry_fly"
    case streamerFly = "streamer_fly"

    var id: String { rawValue }
    var shortTitle: String {
        switch self {
        case .liveAji: "活きアジ"
        case .fukase: "フカセ"
        case .metalJig: "ジグ"
        case .aoriika: "活きイカ"
        case .ishidaiRig: "石鯛ウニ"
        case .dryFly: "ドライ"
        case .streamerFly: "ストリーマー"
        }
    }
    var title: String {
        switch self {
        case .liveAji: "活きアジ泳がせ"
        case .fukase: "フカセ円錐ウキ"
        case .metalJig: "ショアジギング"
        case .aoriika: "活きイカ泳がせ"
        case .ishidaiRig: "石鯛ウニ底物"
        case .dryFly: "ドライ毛鉤"
        case .streamerFly: "ストリーマー"
        }
    }
}

enum HookSpotInfo: String, Equatable {
    case kannuki, upperJaw = "upper_jaw", swallow, lipTip = "lip_tip", lowerJaw = "lower_jaw", foulDorsal = "foul_dorsal", foulTail = "foul_tail"

    enum Tone { case safe, caution, danger }

    var label: String {
        switch self {
        case .kannuki: "カンヌキ貫通"
        case .upperJaw: "上顎ガッチリ"
        case .swallow: "丸呑み・歯切れ注意"
        case .lipTip: "口先皮一枚"
        case .lowerJaw: "下顎薄皮"
        case .foulDorsal: "背スレ掛かり"
        case .foulTail: "尾スレ掛かり"
        }
    }
    var advice: String {
        switch self {
        case .kannuki, .upperJaw: "急なテンション抜けに注意してください"
        case .swallow: "歯で糸が擦れやすい位置です"
        case .lipTip, .lowerJaw: "薄皮掛かりです。強引な巻き上げに注意"
        case .foulDorsal, .foulTail: "スレ掛かりです。引きが強くなります"
        }
    }
    var tone: Tone {
        switch self {
        case .kannuki, .upperJaw: .safe
        case .swallow: .caution
        case .lipTip, .lowerJaw, .foulDorsal, .foulTail: .danger
        }
    }
}

struct Species: Identifiable, Hashable {
    let key: String
    let name: String
    var id: String { key }
    init(_ key: String, _ name: String) { self.key = key; self.name = name }
}

enum GamePhase: String {
    case idle = "IDLE", casting = "CASTING", waiting = "WAITING", bite = "BITE", fighting = "FIGHTING"
    case landed = "LANDED", brokeOff = "BROKE_OFF", escaped = "ESCAPED", hookOut = "HOOK_OUT", miss = "MISS"

    /// The line is out: the habitat and the orientation of the scene must not change under the player.
    var isBusy: Bool { [.casting, .waiting, .bite, .fighting, .landed].contains(self) }
}

/// The "game" object of the simulation's frames.
struct GameState: Equatable {
    var phase = GamePhase.idle
    var species = "", name = ""
    var tension = 0.0, progress = 0.0, drag = 0.55, bite = 0.0, hold = 1.0
    var hookSpot: HookSpotInfo?
    var why = ""
    var isRunning = false
    var cm = 0.0, kg = 0.0, rank = "", isRecord = false
    static let biteWindow = 1.5

    init() {}
    init?(_ json: [String: Any]) {
        guard let raw = json["st"] as? String, let phase = GamePhase(rawValue: raw) else { return nil }
        self.phase = phase
        species = json["sp"] as? String ?? ""
        name = json["name"] as? String ?? ""
        tension = json.number("tension")
        progress = json.number("progress")
        drag = json.number("drag", 0.55)
        bite = json.number("bite")
        hold = json.number("hold", 1.0)
        if let h = json["hook"] as? String, !h.isEmpty { hookSpot = HookSpotInfo(rawValue: h) }
        why = json["why"] as? String ?? ""
        isRunning = json.number("running") > 0
        cm = json.number("cm")
        kg = json.number("kg")
        rank = json["rank"] as? String ?? ""
        isRecord = json.number("record") > 0
    }
}

struct Trophy: Equatable {
    let species, name, rank: String
    let cm, kg: Double
    let isRecord: Bool
}

struct CatchRecords: Equatable {
    struct Best: Equatable { let count: Int; let cm, kg: Double; let rank: String }
    struct Entry: Equatable, Identifiable {
        let id: Int
        let species, name, rank: String
        let cm, kg: Double
        let isRecord: Bool
        let date: Date
    }
    var best: [String: Best] = [:]
    var recent: [Entry] = []
    var total = 0

    init() {}
    init?(_ json: [String: Any]) {
        guard let records = json["records"] as? [String: [String: Any]] else { return nil }
        best = records.mapValues {
            Best(count: Int($0.number("count")), cm: $0.number("best_cm"), kg: $0.number("best_kg"), rank: $0["best_rank"] as? String ?? "C")
        }
        total = Int(json.number("total_catches"))
        recent = (json["recent_catches"] as? [[String: Any]] ?? []).enumerated().map { i, c in
            Entry(id: i, species: c["species"] as? String ?? "", name: c["name"] as? String ?? "", rank: c["rank"] as? String ?? "C",
                  cm: c.number("cm"), kg: c.number("kg"), isRecord: c["is_record"] as? Bool ?? false,
                  date: Date(timeIntervalSince1970: c.number("at")))
        }
    }
}

extension Dictionary where Key == String, Value == Any {
    func number(_ key: String, _ fallback: Double = 0) -> Double { (self[key] as? NSNumber)?.doubleValue ?? fallback }
}

enum SizeText {
    static func length(_ cm: Double) -> String { cm.formatted(.number.precision(.fractionLength(1)).grouping(.never)) }
    static func weight(_ kg: Double) -> String { kg.formatted(.number.precision(.fractionLength(kg < 10 ? 2 : 1)).grouping(.never)) }
}

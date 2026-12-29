import Foundation

enum Habitat: String, CaseIterable, Identifiable {
    case iso, genryu, kushiro, mangrove, kelp, reef, cretaceous, night, trench, arctic, amazon, ocean

    var id: String { rawValue }
    var title: String {
        switch self {
        case .iso: "荒磯"
        case .genryu: "源流"
        case .kushiro: "釧路"
        case .mangrove: "紅樹林"
        case .kelp: "昆布森"
        case .reef: "珊瑚"
        case .cretaceous: "白亜紀"
        case .night: "夜の海"
        case .trench: "熱水"
        case .arctic: "北極"
        case .amazon: "熱帯"
        case .ocean: "巨鯨"
        }
    }
    var isFishable: Bool { self != .amazon && self != .ocean && self != .arctic }
    var tackle: String {
        switch self {
        case .iso: "活きアオリイカ"
        case .genryu: "ドライフライ"
        case .kushiro: "ストリーマー"
        case .mangrove: "汽水ストリーマー"
        case .kelp: "ケルプジグ"
        case .reef: "ルアー"
        case .cretaceous: "太古のルアー"
        case .night: "夜光ルアー"
        case .trench: "深海ジグ"
        case .amazon, .ocean, .arctic: ""
        }
    }
    /// What can be caught here, in the order of the encyclopedia.
    var quarry: [Species] {
        switch self {
        case .iso: [.init("kue", "クエ"), .init("hiramasa", "ヒラマサ"), .init("ishidai", "イシダイ"),
                    .init("ishigakidai", "イシガキダイ"), .init("gure", "グレ（メジナ）"), .init("kasago", "カサゴ"),
                    .init("suzuki", "スズキ"), .init("chinu", "チヌ（クロダイ）"), .init("hirame", "ヒラメ"),
                    .init("karei", "カレイ"), .init("kisu", "キス"), .init("bera", "ベラ"), .init("bora", "ボラ"),
                    .init("utsubo", "ウツボ"), .init("anago", "アナゴ"), .init("nekozame", "ネコザメ"),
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
        case .kelp: [.init("suzuki", "スズキ"), .init("sake", "シロザケ"), .init("benizake", "ベニザケ"),
                     .init("sakuramasu", "サクラマス"), .init("kasago", "カサゴ"), .init("karei", "マコガレイ"),
                     .init("nekozame", "ネコザメ")]
        case .trench: [.init("anglerfish", "チョウチンアンコウ"), .init("sawshark", "ノコギリザメ"), .init("anago", "シンカイアナゴ")]
        case .amazon, .ocean, .arctic: []
        }
    }
    /// Every species once; those that live in two rivers count for both.
    static let allSpecies: Set<String> = Set(allCases.flatMap(\.quarry).map(\.key))
}

struct Species: Identifiable, Hashable {
    let key: String
    let name: String
    var id: String { key }
    init(_ key: String, _ name: String) { self.key = key; self.name = name }
}

enum GamePhase: String {
    case idle = "IDLE", casting = "CASTING", waiting = "WAITING", bite = "BITE", fighting = "FIGHTING"
    case landed = "LANDED", brokeOff = "BROKE_OFF", escaped = "ESCAPED", miss = "MISS"

    /// The line is out: the habitat and the orientation of the scene must not change under the player.
    var isBusy: Bool { [.casting, .waiting, .bite, .fighting, .landed].contains(self) }
}

/// The "game" object of the simulation's frames.
struct GameState: Equatable {
    var phase = GamePhase.idle
    var species = "", name = ""
    var tension = 0.0, progress = 0.0, drag = 0.55, bite = 0.0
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

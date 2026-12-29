import SwiftUI

/// 育成カルテ: the water and the growth of the planted tank.
struct CareSheet: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var raising: [String: Any] = [:]

    private var tank: [String: Any] { raising["tank"] as? [String: Any] ?? [:] }
    private var fish: [[String: Any]] { raising["fish"] as? [[String: Any]] ?? [] }
    private let foods = [("pellet", "人工飼料"), ("krill", "赤虫・オキアミ"), ("live_fish", "生き餌"), ("squid", "イカ切り身")]

    var body: some View {
        NavigationView {
            List {
                Section {
                    reading("水温", tank.number("temp_c"), 1, "℃", 25...28)
                    reading("pH", tank.number("ph"), 2, "", 6.6...7.0)
                    reading("亜硝酸", tank.number("no2"), 2, "ppm", 0...0.3)
                    reading("溶存酸素", tank.number("o2"), 0, "%", 75...100)
                    reading("透明度", tank.number("clarity"), 0, "%", 70...100)
                    reading("濾過", tank.number("filter_health"), 0, "%", 40...100)
                } header: {
                    let warning = tank["warning"] as? String ?? ""
                    Text(warning.isEmpty ? "水質" : "水質 ・ \(warning)")
                }
                Section("世話") {
                    Button("水換え 35%") { perform("water_change") }
                    Button("濾過掃除") { perform("clean_filter") }
                    Toggle("エアレーション", isOn: Binding(get: { tank["aeration"] as? Bool ?? true }, set: { _ in perform("toggle_aeration") }))
                    Menu("餌をやる") { ForEach(foods, id: \.0) { key, name in Button(name) { model.feed(key) } } }
                }
                Section("魚たち") {
                    ForEach(fish.indices, id: \.self) { i in FishRow(fish: fish[i]) }
                }
            }
            .overlay { if raising.isEmpty { ProgressView() } }
            .navigationTitle("育成カルテ")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("閉じる") { dismiss() } } }
        }
        .navigationViewStyle(.stack)
        .preferredColorScheme(.dark)
        .sheetDetents(mediumFirst: true)
        .task {
            while !Task.isCancelled {
                if let next = await model.raising() { raising = next }
                try? await Task.sleep(nanoseconds: 1_000_000_000)
            }
        }
    }

    private func perform(_ action: String) { Task { if let next = await model.care(action) { raising = next } } }

    private func reading(_ label: String, _ value: Double, _ digits: Int, _ unit: String, _ good: ClosedRange<Double>) -> some View {
        HStack {
            Text(label)
            Spacer()
            Text(value.formatted(.number.precision(.fractionLength(digits))) + (unit.isEmpty ? "" : " \(unit)"))
                .monospacedDigit()
                .foregroundStyle(good.contains(value) ? Color.calm : Color.gold)
        }
    }

    private struct FishRow: View {
        let fish: [String: Any]
        var body: some View {
            let count = Int(fish.number("count", 1))
            HStack(spacing: 14) {
                FishThumbnail(species: fish["species"] as? String ?? "").frame(width: 72, height: 44)
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text((fish["name"] as? String ?? "") + (count > 1 ? " ×\(count)" : "")).font(.subheadline.weight(.semibold))
                        Spacer()
                        Text(fish["stage"] as? String ?? "").font(.caption.weight(.semibold)).foregroundStyle(Color.aqua)
                    }
                    ProgressView(value: min(1, fish.number("length_cm") / max(1, fish.number("max_cm", 1)))).tint(.aqua)
                    Text("\(SizeText.length(fish.number("length_cm"))) cm ・ 満腹 \(Int(fish.number("hunger"))) ・ 健康 \(Int(fish.number("health"))) ・ なつき \(Int(fish.number("bond")))")
                        .font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                }
            }
            .accessibilityElement(children: .combine)
        }
    }
}

import SwiftUI

/// 釣果図鑑: everything ever landed, and the outlines of what is still out there.
struct CatchLogSheet: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let records = model.records
        let found = records.best.keys.filter(Habitat.allSpecies.contains).count
        NavigationView {
            List {
                Section {
                    HStack {
                        summary("\(records.total)", "総釣果")
                        Divider()
                        summary("\(found)/\(Habitat.allSpecies.count)", "釣った魚種")
                    }
                    ProgressView(value: Double(found), total: Double(Habitat.allSpecies.count))
                        .tint(.aqua)
                        .accessibilityLabel("図鑑の達成度")
                }
                if !records.recent.isEmpty {
                    Section("最近の釣果") {
                        ForEach(records.recent) { entry in
                            HStack(spacing: 12) {
                                RankBadge(rank: entry.rank)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(entry.name).font(.subheadline.weight(.semibold))
                                    Text(entry.date, format: .dateTime.month().day().hour().minute()).font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                                VStack(alignment: .trailing, spacing: 2) {
                                    Text("\(SizeText.length(entry.cm)) cm").font(.subheadline.weight(.semibold).monospacedDigit())
                                    if entry.isRecord { Text("記録更新").font(.caption2.weight(.bold)).foregroundStyle(Color.gold) }
                                }
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                }
                ForEach(Habitat.allCases.filter(\.isFishable)) { place in
                    Section("\(place.title)（\(place.tackle)）") {
                        ForEach(place.quarry) { SpeciesRow(species: $0, best: records.best[$0.key]) }
                    }
                }
            }
            .navigationTitle("釣果図鑑")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("閉じる") { dismiss() } } }
        }
        .navigationViewStyle(.stack)
        .preferredColorScheme(.dark)
        .sheetDetents()
    }

    private func summary(_ value: String, _ label: String) -> some View {
        VStack(spacing: 3) {
            Text(value).font(.system(.title, design: .rounded).weight(.heavy).monospacedDigit())
            Text(label).font(.caption).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }
}

private struct SpeciesRow: View {
    let species: Species
    let best: CatchRecords.Best?

    var body: some View {
        HStack(spacing: 14) {
            FishThumbnail(species: species.key, isKnown: best != nil).frame(width: 84, height: 48)
            VStack(alignment: .leading, spacing: 3) {
                Text(best == nil ? "？？？" : species.name).font(.subheadline.weight(.semibold))
                if let best {
                    Text("最大 \(SizeText.length(best.cm)) cm ・ \(SizeText.weight(best.kg)) kg").font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                    Text("\(best.count) 匹").font(.caption).foregroundStyle(.secondary)
                } else {
                    Text("まだ釣っていません").font(.caption).foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 0)
            if let best { RankBadge(rank: best.rank, size: 36) }
        }
        .accessibilityElement(children: .combine)
    }
}

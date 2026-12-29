import SwiftUI

/// Where the water comes from: the engine in this phone, or the three Macs at home. And how it looks, sounds and feels.
struct ConnectionSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var mode = LinkMode.standalone
    @State private var address = ""
    @State private var role = ScreenRole.auto
    @State private var verdict: String?
    @State private var isTesting = false

    private var isValid: Bool { mode == .standalone || AppModel.normalized(address) != nil }

    var body: some View {
        @Bindable var model = model
        NavigationStack {
            Form {
                Section {
                    choice(.standalone, "スタンドアロン（オフライン動作）", "この iPhone の中だけで動きます。釣果もここに残ります。", "iphone")
                    choice(.macSync, "自宅 Mac 3台同期", "Mac の水槽と同じ海を見て、釣りの相手になります。", "desktopcomputer")
                } header: { Text("接続") }

                if mode == .macSync {
                    Section {
                        TextField("http://192.168.1.10:18880", text: $address)
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .accessibilityLabel("サーバーの URL")
                            .onChange(of: address) { verdict = nil }
                        Picker("表示する画面", selection: $role) { ForEach(ScreenRole.allCases) { Text($0.title).tag($0) } }
                        Button {
                            isTesting = true
                            Task { verdict = await model.probe(address); isTesting = false }
                        } label: {
                            HStack { Text("接続を確認"); Spacer(); if isTesting { ProgressView() } }
                        }
                        .disabled(isTesting || !isValid)
                    } header: { Text("Mac のサーバー") } footer: {
                        Text(verdict ?? "外出先からは Tailscale Serve の HTTPS URL（例: https://your-mac.ts.net:50443/aquarium）、自宅 Wi-Fi では LAN IP（例: http://192.168.x.x:18880）を指定してください。")
                    }
                }

                Section("見た目と音") {
                    Picker("光", selection: Binding(get: { model.lighting }, set: { model.setLighting($0) })) {
                        Text("陽光").tag("day"); Text("夕凪").tag("sunset"); Text("深海").tag("deepnight"); Text("発光").tag("biolum")
                    }
                    .pickerStyle(.segmented)
                    Toggle("音", isOn: $model.isAudioOn)
                    if model.isAudioOn {
                        Slider(value: $model.volume, in: 0.1...1) { Text("音量") } minimumValueLabel: { Image(systemName: "speaker.fill") } maximumValueLabel: { Image(systemName: "speaker.wave.3.fill") }
                    }
                    Toggle("振動", isOn: $model.isHapticsOn)
                    Toggle("傾けて奥行きを動かす", isOn: $model.isTiltOn)
                }
            }
            .navigationTitle("接続と設定")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("完了") { model.connect(mode, address: address, role: role); dismiss() }.disabled(!isValid)
                }
            }
        }
        .preferredColorScheme(.dark)
        .presentationDetents([.large, .medium])
        .onAppear {
            mode = model.linkMode
            address = model.serverAddress
            role = model.role
        }
    }

    private func choice(_ value: LinkMode, _ title: String, _ detail: String, _ symbol: String) -> some View {
        Button { withAnimation { mode = value } } label: {
            HStack(spacing: 14) {
                Image(systemName: symbol).font(.title3).foregroundStyle(Color.aqua).frame(width: 30)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).foregroundStyle(.primary)
                    Text(detail).font(.caption).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
                Image(systemName: "checkmark").fontWeight(.bold).foregroundStyle(Color.aqua).opacity(mode == value ? 1 : 0)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(mode == value ? .isSelected : [])
    }
}

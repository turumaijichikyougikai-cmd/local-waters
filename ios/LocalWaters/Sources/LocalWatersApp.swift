import SwiftUI

@main
struct LocalWatersApp: App {
    @StateObject private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(model)
                .preferredColorScheme(.dark)
                .task { await model.start() }
                .onChange(of: scenePhase) { phase in
                    switch phase {
                    case .active: model.enterForeground()
                    case .background: model.enterBackground()
                    default: model.setReeling(false)
                    }
                }
        }
    }
}

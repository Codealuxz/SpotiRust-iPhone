import SwiftUI

@main
struct SpotiRustWatchApp: App {
    @StateObject private var link = PhoneLink()
    @Environment(\.scenePhase) private var scenePhase
    @State private var page = WatchPage.playing

    var body: some Scene {
        WindowGroup {
            TabView(selection: $page) {
                NavigationStack { HomeView(page: $page) }.tag(WatchPage.home)
                NavigationStack { NowPlayingView() }.tag(WatchPage.playing)
                NavigationStack { LibraryView(page: $page) }.tag(WatchPage.library)
            }
            .tabViewStyle(.page)
            .environmentObject(link)
            .tint(link.accent)
            .animation(.easeOut(duration: 0.4), value: link.accent)
            .onChange(of: scenePhase, initial: true) { _, phase in
                if phase == .active { link.startWatching() } else { link.stopWatching() }
            }
        }
    }
}

enum WatchPage: Hashable { case home, playing, library }

enum Palette {
    static let accent = Color(red: 0.776, green: 0.941, blue: 0.302)
    static let panel = Color(red: 0.094, green: 0.106, blue: 0.122)
    static let muted = Color.white.opacity(0.6)
}

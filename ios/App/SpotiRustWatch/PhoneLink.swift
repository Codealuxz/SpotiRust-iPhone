import Foundation
import SwiftUI
import WatchConnectivity

// Tout passe par l'iPhone (WatchConnectivity) : la montre ne contacte jamais Spotify.
struct NowPlaying: Equatable {
    var id: String?
    var title = ""
    var artist = ""
    var playing = false
    var position: Double = 0
    var duration: Double = 0
    var rate: Double = 1
    var at = Date()
    var liked: Bool?
    var device = ""
    var remote = false
    var volume: Double?
    var canVolume = false

    func elapsed(at date: Date) -> Double {
        let value = position + (playing ? date.timeIntervalSince(at) * rate : 0)
        return duration > 0 ? min(max(0, value), duration) : max(0, value)
    }
}

struct WatchItem: Identifiable, Equatable {
    let kind: String
    let itemId: String
    let uri: String
    let name: String
    let subtitle: String
    let image: URL?
    var id: String { kind + ":" + itemId }

    init?(_ entry: [String: Any]) {
        guard let kind = entry["kind"] as? String, let itemId = entry["id"] as? String else { return nil }
        self.kind = kind
        self.itemId = itemId
        uri = entry["uri"] as? String ?? ""
        name = entry["name"] as? String ?? ""
        subtitle = entry["subtitle"] as? String ?? ""
        image = (entry["image"] as? String).flatMap(URL.init(string:))
    }
}

struct WatchShelf: Identifiable, Equatable {
    let id: String
    let title: String
    let items: [WatchItem]
}

struct WatchDevice: Identifiable, Equatable {
    let id: String
    let name: String
    let type: String
    let active: Bool
}

@MainActor
final class PhoneLink: NSObject, ObservableObject, WCSessionDelegate {
    @Published private(set) var now = NowPlaying()
    @Published private(set) var art: UIImage?
    @Published private(set) var accent = Palette.accent
    @Published private(set) var reachable = true
    @Published private(set) var activated = false
    @Published private(set) var busy = false
    @Published var notice: String?
    @Published private(set) var home: [WatchShelf] = []
    @Published private(set) var library: [WatchItem] = []
    @Published private(set) var libraryLoaded = false
    @Published private(set) var libraryLoading = false
    private var libraryReceivedAt = Date.distantPast
    private var reachTask: Task<Void, Never>?

    private var artId: String?
    private var volumeTask: Task<Void, Never>?
    private var watchdog: Task<Void, Never>?
    let player = WatchPlayer()
    private var lastState = Date.distantPast
    private var nextEndCheck = Date.distantPast

    override init() {
        super.init()
        player.onChange = { [weak self] in self?.followPlayer() }
        if let saved = Self.readLibrary() { applyLibrary(saved) }
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    var hasTrack: Bool { now.id != nil }

    // MARK: Commandes

    func send(_ command: String, _ extra: [String: Any] = [:]) async -> [String: Any]? {
        guard WCSession.default.activationState == .activated, WCSession.default.isReachable else {
            notice = "iPhone injoignable"
            return nil
        }
        var message = extra
        message["cmd"] = command
        busy = true
        defer { busy = false }
        do {
            let reply = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<[String: Any], Error>) in
                WCSession.default.sendMessage(message, replyHandler: { continuation.resume(returning: $0) }, errorHandler: { continuation.resume(throwing: $0) })
            }
            apply(reply)
            if let error = reply["error"] as? String { notice = error }
            return reply
        } catch {
            switch (error as? WCError)?.code {
            case .messageReplyTimedOut?: notice = "L’iPhone met trop de temps à répondre"
            case .notReachable?, .deviceNotPaired?, .companionAppNotInstalled?: notice = "iPhone injoignable"
            default: notice = "Échange avec l’iPhone impossible"
            }
            print("Montre : \(command) en échec (\(error.localizedDescription))")
            return nil
        }
    }

    func command(_ name: String) {
        if player.active {
            switch name {
            case "toggle": player.toggle()
            case "next": player.next()
            case "previous": player.previous()
            default: break
            }
            return
        }
        if name == "toggle" { now.position = now.elapsed(at: Date()); now.at = Date(); now.playing.toggle() }
        if name == "next" || name == "previous" { now.position = 0; now.at = Date() }
        Task { await send(name) }
    }

    func toggleLike() {
        let current = now.liked ?? false
        now.liked = !current
        var extra: [String: Any] = ["liked": current]
        if player.active, let id = now.id { extra["trackId"] = id }
        Task { await send("like", extra) }
    }

    // La couronne envoie beaucoup de valeurs : seule la dernière part, regroupée.
    func setVolume(_ value: Double) {
        now.volume = value
        if player.active { return player.setVolume(value) }
        volumeTask?.cancel()
        volumeTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            _ = await self?.send("volume", ["value": value])
            if !Task.isCancelled { self?.volumeTask = nil }
        }
    }

    func devices() async -> [WatchDevice] {
        let watch = WatchDevice(id: Self.watchDevice, name: "Apple Watch", type: "Watch", active: player.active)
        guard let reply = await send("devices"), let list = reply["devices"] as? [[String: Any]] else { return [watch] }
        return [watch] + list.compactMap { entry in
            guard let id = entry["id"] as? String else { return nil }
            return WatchDevice(id: id, name: entry["name"] as? String ?? "Appareil", type: entry["type"] as? String ?? "", active: !player.active && entry["active"] as? Bool ?? false)
        }
    }

    func transfer(to device: WatchDevice) async -> Bool {
        if device.id == Self.watchDevice {
            guard await player.activateSession() else {
                notice = "Connecte des écouteurs Bluetooth à la montre"
                return false
            }
            guard let reply = await send("transfer", ["id": device.id]) else { return false }
            return reply["error"] == nil
        }
        if player.active, let track = player.current {
            let position = player.position
            guard let reply = await send("resumeFromWatch", ["target": device.id, "trackId": track.id, "position": position]), reply["error"] == nil else { return false }
            player.stop()
            return true
        }
        guard let reply = await send("transfer", ["id": device.id]), reply["error"] == nil else { return false }
        now.device = device.name
        Task {
            try? await Task.sleep(for: .seconds(2))
            refresh()
        }
        return true
    }

    static let watchDevice = "watch"

    private func followPlayer() {
        guard player.active else {
            if now.device == "Apple Watch" { now = NowPlaying(); art = nil; accent = Palette.accent; refresh() }
            return
        }
        let track = player.current
        var next = NowPlaying()
        next.id = track?.id
        next.title = track?.title ?? ""
        next.artist = player.waiting ? "Transfert vers la montre…" : (track?.artist ?? "")
        next.playing = player.playing
        next.position = player.position
        next.duration = player.duration
        next.at = Date()
        next.liked = next.id == now.id ? now.liked : nil
        next.device = "Apple Watch"
        next.volume = player.volume
        next.canVolume = true
        now = next
        if art !== player.art {
            art = player.art
            accent = art.flatMap(CoverAccent.of) ?? Palette.accent
        }
    }

    // La bibliothèque arrive à part (transferUserInfo) et reste gardée sur la montre : elle s'affiche tout de suite.
    func loadLibrary(force: Bool = false) async {
        guard force || Date().timeIntervalSince(libraryReceivedAt) > Self.libraryFreshSeconds, !libraryLoading else { return }
        libraryLoading = true
        defer { libraryLoading = false }
        let asked = Date()
        guard await send("library") != nil else { return }
        while libraryReceivedAt < asked, Date().timeIntervalSince(asked) < Self.libraryWaitSeconds {
            try? await Task.sleep(for: .milliseconds(300))
        }
    }

    private func applyLibrary(_ info: [String: Any]) {
        let items = { (list: Any?) in (list as? [[String: Any]] ?? []).compactMap(WatchItem.init) }
        home = (info["home"] as? [[String: Any]] ?? []).compactMap { shelf in
            guard let id = shelf["id"] as? String else { return nil }
            return WatchShelf(id: id, title: shelf["title"] as? String ?? "", items: items(shelf["items"]))
        }
        library = items(info["library"])
        libraryLoaded = true
    }

    nonisolated private static let libraryFile = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("library.plist")
    private static let libraryFreshSeconds: TimeInterval = 60
    private static let libraryWaitSeconds: TimeInterval = 10

    private static func readLibrary() -> [String: Any]? {
        guard let data = try? Data(contentsOf: libraryFile) else { return nil }
        return try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any]
    }

    nonisolated private static func saveLibrary(_ info: [String: Any]) {
        do {
            let data = try PropertyListSerialization.data(fromPropertyList: info, format: .binary, options: 0)
            try data.write(to: libraryFile, options: .atomic)
        } catch {
            print("Montre : bibliothèque non gardée (\(error.localizedDescription))")
        }
    }

    // Un bref décrochage Bluetooth ne doit pas afficher l'alerte : on attend qu'il dure.
    private func setReachable(_ value: Bool) {
        reachTask?.cancel()
        if value {
            reachable = true
            notice = nil
            return
        }
        reachTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(Self.unreachableGraceSeconds))
            guard !Task.isCancelled, !WCSession.default.isReachable else { return }
            self?.reachable = false
        }
    }

    private static let unreachableGraceSeconds: TimeInterval = 4

    func play(_ item: WatchItem, in shelf: WatchShelf? = nil) async -> Bool {
        var extra: [String: Any] = ["kind": item.kind, "id": item.itemId, "uri": item.uri]
        if let shelf, item.kind == "track" {
            extra["shelf"] = shelf.id
            extra["uris"] = shelf.items.map(\.uri)
        }
        guard let reply = await send("playItem", extra) else { return false }
        return reply["error"] == nil
    }

    func refresh() {
        Task { await send("state") }
    }

    // L'iPhone suspendu ne pousse plus rien : la montre redemande l'état à la fin du titre et de temps en temps.
    func startWatching() {
        watchdog?.cancel()
        refresh()
        watchdog = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                self?.checkStale()
            }
        }
    }

    func stopWatching() {
        watchdog?.cancel()
        watchdog = nil
    }

    private func checkStale() {
        guard reachable, !busy, !player.active else { return }
        let date = Date()
        if hasTrack, now.playing, now.duration > 0, now.elapsed(at: date) >= now.duration - 0.5, date >= nextEndCheck {
            nextEndCheck = date.addingTimeInterval(Self.endRetrySeconds)
            return refresh()
        }
        if date.timeIntervalSince(lastState) > (now.playing ? Self.staleSeconds : Self.idleStaleSeconds) {
            lastState = date
            refresh()
        }
    }

    private static let endRetrySeconds: TimeInterval = 4
    private static let staleSeconds: TimeInterval = 6
    private static let idleStaleSeconds: TimeInterval = 15

    // MARK: État reçu

    private func apply(_ state: [String: Any]) {
        if player.active {
            if let liked = state["liked"] as? Bool, state["trackId"] == nil || state["trackId"] as? String == now.id { now.liked = liked }
            return
        }
        guard state["playing"] != nil || state["t"] as? String == "state" else { return }
        lastState = Date()
        var next = now
        next.id = state["id"] as? String
        next.title = state["title"] as? String ?? ""
        next.artist = state["artist"] as? String ?? ""
        next.playing = state["playing"] as? Bool ?? false
        next.position = state["position"] as? Double ?? 0
        next.duration = state["duration"] as? Double ?? 0
        next.rate = state["rate"] as? Double ?? 1
        next.at = (state["at"] as? Double).map { Date(timeIntervalSince1970: $0) } ?? Date()
        if let liked = state["liked"] as? Bool { next.liked = liked } else if next.id != now.id { next.liked = nil }
        next.device = state["device"] as? String ?? next.device
        next.remote = state["remote"] as? Bool ?? false
        if volumeTask == nil { next.volume = state["volume"] as? Double }
        next.canVolume = state["canVolume"] as? Bool ?? false
        now = next
        if let data = state["art"] as? Data, let id = state["artId"] as? String, id != artId {
            artId = id
            art = UIImage(data: data)
            accent = art.flatMap(CoverAccent.of) ?? Palette.accent
        } else if next.id != artId {
            art = nil
        }
    }

    // MARK: WCSessionDelegate

    nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        let context = session.receivedApplicationContext
        let reachable = session.isReachable
        Task { @MainActor in
            self.activated = activationState == .activated
            self.setReachable(reachable)
            if !context.isEmpty { self.apply(context) }
            if reachable { self.refresh() }
        }
    }

    nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
        let reachable = session.isReachable
        Task { @MainActor in
            self.setReachable(reachable)
            if reachable { self.refresh() }
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        Task { @MainActor in self.apply(applicationContext) }
    }

    nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        Task { @MainActor in self.apply(message) }
    }

    nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
        if userInfo["t"] as? String == "library" {
            Self.saveLibrary(userInfo)
            Task { @MainActor in
                self.libraryReceivedAt = Date()
                self.applyLibrary(userInfo)
            }
            return
        }
        guard userInfo["t"] as? String == "queue" else { return }
        let items = (userInfo["items"] as? [[String: Any]] ?? []).compactMap(WatchTrack.init)
        let position = userInfo["position"] as? Double ?? 0
        let replace = userInfo["replace"] as? Bool ?? true
        Task { @MainActor in self.player.receive(items, position: position, replace: replace) }
    }

    // Le fichier reçu est effacé dès la sortie de cette méthode : il faut le déplacer ici, sans attendre.
    nonisolated func session(_ session: WCSession, didReceive file: WCSessionFile) {
        guard let key = file.metadata?["key"] as? String else { return }
        let target = WatchPlayer.folder.appendingPathComponent("\(WatchPlayer.safe(key)).m4a")
        try? FileManager.default.removeItem(at: target)
        do {
            try FileManager.default.moveItem(at: file.fileURL, to: target)
        } catch {
            print("Montre : titre reçu non gardé (\(error.localizedDescription))")
            return
        }
        Task { @MainActor in self.player.fileArrived(key: key, url: target) }
    }
}

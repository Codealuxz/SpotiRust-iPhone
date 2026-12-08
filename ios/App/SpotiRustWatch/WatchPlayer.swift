import AVFoundation
import MediaPlayer
import UIKit

struct WatchTrack: Equatable {
    let key: String
    let id: String
    let title: String
    let artist: String
    let artwork: URL?
    let duration: Double

    init?(_ entry: [String: Any]) {
        guard let key = entry["key"] as? String, let id = entry["id"] as? String else { return nil }
        self.key = key
        self.id = id
        title = entry["title"] as? String ?? ""
        artist = entry["artist"] as? String ?? ""
        artwork = (entry["artwork"] as? String).flatMap(URL.init(string:))
        duration = entry["duration"] as? Double ?? 0
    }
}

// Lecture sur la montre elle-même : les titres arrivent de l'iPhone en fichiers, le son part dans les écouteurs Bluetooth.
@MainActor
final class WatchPlayer: NSObject, AVAudioPlayerDelegate {
    private(set) var active = false
    private(set) var queue: [WatchTrack] = []
    private(set) var index = 0
    private(set) var waiting = false
    private(set) var art: UIImage?
    private(set) var volume: Double = 1
    var onChange: (() -> Void)?

    private var player: AVAudioPlayer?
    private var files: [String: URL] = [:]
    private var startAt: Double = 0
    private var artFor: URL?
    private var commandsReady = false

    nonisolated static let folder: URL = {
        let url = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("WatchAudio", isDirectory: true)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }()

    var current: WatchTrack? { queue.indices.contains(index) ? queue[index] : nil }
    var playing: Bool { player?.isPlaying ?? false }
    var position: Double { player?.currentTime ?? startAt }
    var duration: Double { player?.duration ?? current?.duration ?? 0 }

    // Sans écouteurs, watchOS ouvre ici le choix de l'appareil Bluetooth.
    func activateSession() async -> Bool {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playback, mode: .default, policy: .longFormAudio)
        } catch {
            print("Audio montre : catégorie refusée (\(error.localizedDescription))")
            return false
        }
        return await withCheckedContinuation { continuation in
            session.activate(options: []) { ok, error in
                if let error { print("Audio montre : session refusée (\(error.localizedDescription))") }
                continuation.resume(returning: ok)
            }
        }
    }

    func receive(_ items: [WatchTrack], position: Double, replace: Bool) {
        if replace {
            player?.stop()
            player = nil
            queue = items
            index = 0
            startAt = position
            active = true
            purge(keeping: Set(items.map(\.key)))
            setupCommands()
        } else {
            let known = Set(queue.map(\.key))
            queue += items.filter { !known.contains($0.key) }
        }
        start()
    }

    func fileArrived(key: String, url: URL) {
        files[key] = url
        if current?.key == key, player == nil { start() } else { changed() }
    }

    func toggle() {
        guard let player else { return start() }
        if player.isPlaying { player.pause() } else { player.play() }
        changed()
    }

    func next() { move(to: index + 1) }

    func previous() {
        if position > 3, let player { player.currentTime = 0; return changed() }
        move(to: index - 1)
    }

    func setVolume(_ value: Double) {
        volume = min(1, max(0, value))
        player?.volume = Float(volume)
    }

    func stop() {
        player?.stop()
        player = nil
        active = false
        waiting = false
        queue = []
        art = nil
        artFor = nil
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        onChange?()
    }

    private func move(to target: Int) {
        guard queue.indices.contains(target) else { return }
        player?.stop()
        player = nil
        index = target
        startAt = 0
        start()
    }

    private func start() {
        guard active, player == nil, let track = current else { return changed() }
        loadArt(track.artwork)
        guard let url = files[track.key] ?? existing(track.key) else {
            waiting = true
            return changed()
        }
        waiting = false
        do {
            let next = try AVAudioPlayer(contentsOf: url)
            next.delegate = self
            next.volume = Float(volume)
            next.currentTime = min(startAt, max(0, next.duration - 1))
            startAt = 0
            next.play()
            player = next
        } catch {
            print("Audio montre : titre illisible (\(error.localizedDescription))")
            if queue.indices.contains(index + 1) { return move(to: index + 1) }
        }
        changed()
    }

    private func existing(_ key: String) -> URL? {
        let url = Self.folder.appendingPathComponent("\(Self.safe(key)).m4a")
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

    nonisolated static func safe(_ key: String) -> String {
        String(key.unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) })
    }

    // La montre a peu de place : seuls les titres de la file en cours restent.
    private func purge(keeping keys: Set<String>) {
        let keep = Set(keys.map(Self.safe))
        guard let entries = try? FileManager.default.contentsOfDirectory(at: Self.folder, includingPropertiesForKeys: nil) else { return }
        for url in entries where !keep.contains(url.deletingPathExtension().lastPathComponent) {
            try? FileManager.default.removeItem(at: url)
        }
        files = files.filter { keys.contains($0.key) }
    }

    private func loadArt(_ url: URL?) {
        guard url != artFor else { return }
        artFor = url
        art = nil
        guard let url else { return }
        Task { [weak self] in
            guard let (data, _) = try? await URLSession.shared.data(from: url), let image = UIImage(data: data) else { return }
            guard let self, self.artFor == url else { return }
            self.art = image
            self.changed()
        }
    }

    private func changed() {
        publishNowPlaying()
        onChange?()
    }

    private func publishNowPlaying() {
        guard active, let track = current else { return }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: track.title,
            MPMediaItemPropertyArtist: track.artist,
            MPMediaItemPropertyPlaybackDuration: duration,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: position,
            MPNowPlayingInfoPropertyPlaybackRate: playing ? 1.0 : 0.0,
        ]
        if let art { info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: art.size) { _ in art } }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    private func setupCommands() {
        guard !commandsReady else { return }
        commandsReady = true
        let center = MPRemoteCommandCenter.shared()
        center.playCommand.addTarget { [weak self] _ in MainActor.assumeIsolated { self?.remote { if !$0.playing { $0.toggle() } } ?? .commandFailed } }
        center.pauseCommand.addTarget { [weak self] _ in MainActor.assumeIsolated { self?.remote { if $0.playing { $0.toggle() } } ?? .commandFailed } }
        center.togglePlayPauseCommand.addTarget { [weak self] _ in MainActor.assumeIsolated { self?.remote { $0.toggle() } ?? .commandFailed } }
        center.nextTrackCommand.addTarget { [weak self] _ in MainActor.assumeIsolated { self?.remote { $0.next() } ?? .commandFailed } }
        center.previousTrackCommand.addTarget { [weak self] _ in MainActor.assumeIsolated { self?.remote { $0.previous() } ?? .commandFailed } }
    }

    private func remote(_ action: (WatchPlayer) -> Void) -> MPRemoteCommandHandlerStatus {
        guard active else { return .noActionableNowPlayingItem }
        action(self)
        return .success
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in
            guard self.player === player else { return }
            if self.queue.indices.contains(self.index + 1) { self.next() } else { self.changed() }
        }
    }
}

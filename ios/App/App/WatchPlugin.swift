import UIKit
import AVFoundation
import Capacitor
import WatchConnectivity

// Pont avec l'app Apple Watch : la montre ne parle qu'à l'iPhone, jamais à Spotify.
// App au premier plan, la page web fait le travail ; app en arrière-plan (WebView gelée), le natif prend le relais.
@objc(WatchPlugin)
public class WatchPlugin: CAPPlugin, CAPBridgedPlugin, WCSessionDelegate {
    public let identifier = "WatchPlugin"
    public let jsName = "Watch"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "update", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "respond", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "sendQueue", returnType: CAPPluginReturnPromise)
    ]

    private static let pushInterval: TimeInterval = 0.5
    private static let replyTimeout: TimeInterval = 25
    private static let watchBitRate = 128_000
    private static let artSize: CGFloat = 160

    private var extras: [String: Any] = [:]
    private var library: [String: Any]?
    private var token: String?
    private var tokenExpiry: Date = .distantPast
    private var pending: [String: ([String: Any]) -> Void] = [:]
    private var pushTimer: Timer?
    private var lastPush = Date.distantPast
    private var sentArtFor: String?
    private var artData: Data?
    private let encoder = DispatchQueue(label: "spotirust.watch.encoder", qos: .userInitiated)

    override public func load() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
        DispatchQueue.main.async {
            NativePlayerPlugin.shared?.onPublish = { [weak self] in self?.schedulePush() }
        }
    }

    // MARK: Côté page web

    @objc func update(_ call: CAPPluginCall) {
        let values = call.options as? [String: Any] ?? [:]
        DispatchQueue.main.async {
            if let token = values["token"] as? String, let expiry = values["tokenExpiresAt"] as? Double {
                self.token = token
                self.tokenExpiry = Date(timeIntervalSince1970: expiry / 1000)
            }
            if let library = values["library"] as? [String: Any], let clean = Self.plist(library) as? [String: Any] {
                self.library = clean
                self.sendLibrary()
            }
            // Une mise à jour de bibliothèque seule ne doit pas effacer l'état du titre.
            if values["library"] == nil {
                for key in ["liked", "device", "volume", "canVolume", "trackId"] {
                    if let value = values[key], !(value is NSNull) { self.extras[key] = value } else { self.extras.removeValue(forKey: key) }
                }
            }
            self.schedulePush()
            call.resolve()
        }
    }

    @objc func respond(_ call: CAPPluginCall) {
        let id = call.getString("requestId") ?? ""
        let result = call.getObject("result") as? [String: Any] ?? [:]
        DispatchQueue.main.async {
            self.pending.removeValue(forKey: id)?(result)
            call.resolve()
        }
    }

    // Lecture sur la montre : la file part en métadonnées, chaque titre suit en fichier AAC (l'Opus en CAF ne se lit pas partout).
    @objc func sendQueue(_ call: CAPPluginCall) {
        let items = call.getArray("items") as? [[String: Any]] ?? []
        let position = call.getDouble("position") ?? 0
        let replace = call.getBool("replace") ?? true
        guard WCSession.isSupported(), WCSession.default.activationState == .activated, WCSession.default.isWatchAppInstalled else {
            return call.reject("Montre indisponible")
        }
        let ready = items.filter { ($0["key"] as? String).flatMap(NativePlayerPlugin.audioFile(for:)) != nil }
        guard !ready.isEmpty else { return call.reject("Titres pas encore téléchargés sur l’iPhone") }
        WCSession.default.transferUserInfo(["t": "queue", "items": ready, "position": position, "replace": replace])
        encoder.async {
            for entry in ready {
                guard let key = entry["key"] as? String, let source = NativePlayerPlugin.audioFile(for: key) else { continue }
                do {
                    let file = try Self.encodeForWatch(source, key: key)
                    DispatchQueue.main.async { WCSession.default.transferFile(file, metadata: ["key": key]) }
                } catch {
                    print("Montre : conversion impossible (\(error.localizedDescription))")
                }
            }
        }
        call.resolve(["sent": ready.count])
    }

    private static func encodeForWatch(_ source: URL, key: String) throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("WatchAudio", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let name = String(key.unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) })
        let target = folder.appendingPathComponent("\(name).m4a")
        if FileManager.default.fileExists(atPath: target.path) { return target }
        let partial = folder.appendingPathComponent("\(name)-part.m4a")
        try? FileManager.default.removeItem(at: partial)
        let input = try AVAudioFile(forReading: source)
        let format = input.processingFormat
        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: format.sampleRate,
            AVNumberOfChannelsKey: format.channelCount,
            AVEncoderBitRateKey: watchBitRate,
        ]
        do {
            let output = try AVAudioFile(forWriting: partial, settings: settings, commonFormat: format.commonFormat, interleaved: format.isInterleaved)
            guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 32_768) else { throw CocoaError(.fileWriteUnknown) }
            while input.framePosition < input.length {
                try input.read(into: buffer)
                if buffer.frameLength == 0 { break }
                try output.write(from: buffer)
            }
        }
        try FileManager.default.moveItem(at: partial, to: target)
        return target
    }

    public func session(_ session: WCSession, didFinish fileTransfer: WCSessionFileTransfer, error: Error?) {
        if let error { print("Montre : titre non transféré (\(error.localizedDescription))") }
        try? FileManager.default.removeItem(at: fileTransfer.file.fileURL)
    }

    @objc func status(_ call: CAPPluginCall) {
        guard WCSession.isSupported() else { return call.resolve(["paired": false, "installed": false, "reachable": false]) }
        let session = WCSession.default
        call.resolve(["paired": session.isPaired, "installed": session.isWatchAppInstalled, "reachable": session.isReachable])
    }

    // MARK: Envoi de l'état

    private func schedulePush() {
        DispatchQueue.main.async {
            guard self.pushTimer == nil else { return }
            let wait = max(0, Self.pushInterval - Date().timeIntervalSince(self.lastPush))
            self.pushTimer = Timer.scheduledTimer(withTimeInterval: wait, repeats: false) { [weak self] _ in
                self?.pushTimer = nil
                self?.push()
            }
        }
    }

    private func snapshot() -> [String: Any] {
        var state = NativePlayerPlugin.shared?.watchSnapshot() ?? ["playing": false]
        let id = state["id"] as? String
        // Le like et le volume viennent de la page : on ne les garde que s'ils parlent du même titre.
        if let trackId = extras["trackId"] as? String, trackId == id, let liked = extras["liked"] { state["liked"] = liked }
        // App en arrière-plan, la page ne suit plus les changements d'appareil : le natif fait foi.
        let nativeDevice = state["device"] != nil && !webAlive
        if !nativeDevice { for key in ["device", "volume", "canVolume"] { if let value = extras[key] { state[key] = value } } }
        if let id, let image = NativePlayerPlugin.shared?.artworkImage {
            if sentArtFor != id { artData = Self.thumbnail(image); sentArtFor = id }
            if let artData { state["art"] = artData; state["artId"] = id }
        }
        state["t"] = "state"
        return state
    }

    private func push() {
        lastPush = Date()
        guard WCSession.isSupported(), WCSession.default.activationState == .activated, WCSession.default.isPaired, WCSession.default.isWatchAppInstalled else { return }
        let state = snapshot()
        do {
            try WCSession.default.updateApplicationContext(state)
        } catch {
            print("Montre : contexte refusé (\(error.localizedDescription))")
        }
        if WCSession.default.isReachable {
            WCSession.default.sendMessage(state, replyHandler: nil) { error in print("Montre : état non remis (\(error.localizedDescription))") }
        }
    }

    // WatchConnectivity refuse tout ce qui n'est pas plist (null compris) et l'erreur ressemblait à un iPhone injoignable.
    static func plist(_ value: Any) -> Any? {
        switch value {
        case is NSNull: return nil
        case let dictionary as [String: Any]: return dictionary.compactMapValues { plist($0) }
        case let array as [Any]: return array.compactMap { plist($0) }
        case is String, is NSNumber, is Data, is Date: return value
        default: return nil
        }
    }

    // La bibliothèque part en tâche de fond (sans limite de taille ni besoin que la montre soit ouverte) ; seule la dernière compte.
    private func sendLibrary() {
        guard let library, WCSession.isSupported(), WCSession.default.activationState == .activated, WCSession.default.isWatchAppInstalled else { return }
        for transfer in WCSession.default.outstandingUserInfoTransfers where transfer.userInfo["t"] as? String == "library" { transfer.cancel() }
        var info = library
        info["t"] = "library"
        WCSession.default.transferUserInfo(info)
    }

    private static func thumbnail(_ image: UIImage) -> Data? {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let side = artSize
        let rendered = UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).image { _ in
            image.draw(in: CGRect(x: 0, y: 0, width: side, height: side))
        }
        return rendered.jpegData(compressionQuality: 0.7)
    }

    // MARK: Commandes de la montre

    public func session(_ session: WCSession, didReceiveMessage message: [String: Any], replyHandler: @escaping ([String: Any]) -> Void) {
        DispatchQueue.main.async { self.handle(message, reply: replyHandler) }
    }

    public func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        DispatchQueue.main.async { self.handle(message, reply: { _ in }) }
    }

    private var webAlive: Bool { UIApplication.shared.applicationState == .active }

    private func handle(_ message: [String: Any], reply: @escaping ([String: Any]) -> Void) {
        let command = message["cmd"] as? String ?? ""
        let answer: ([String: Any]) -> Void = { [weak self] extra in
            var result = self?.snapshot() ?? [:]
            result.merge(Self.plist(extra) as? [String: Any] ?? [:]) { _, new in new }
            reply(result)
            self?.schedulePush()
        }
        switch command {
        case "state":
            // Page ouverte : elle sonde déjà Spotify. Sinon l'app vient d'être réveillée par la montre et relit elle-même.
            guard !webAlive, let player = NativePlayerPlugin.shared else { return answer([:]) }
            player.refreshRemote { _ in answer([:]) }
        case "play", "pause", "toggle", "next", "previous":
            guard let player = NativePlayerPlugin.shared else { return answer(["error": "Lecteur indisponible"]) }
            player.perform(command)
            let remote = player.watchSnapshot()["remote"] as? Bool ?? false
            guard remote, command == "next" || command == "previous", !webAlive else {
                return DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { answer([:]) }
            }
            // Spotify met un instant à changer de titre : relire trop tôt renverrait l'ancien, bloqué à la fin.
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { player.refreshRemote(minInterval: 0) { _ in answer([:]) } }
        case "library":
            // Réponse courte : les données suivent par sendLibrary, la page les rafraîchit si elle tourne.
            if webAlive { notifyListeners("command", data: ["cmd": "library", "requestId": UUID().uuidString]) }
            sendLibrary()
            reply(["t": "library", "cached": library != nil])
        case "like", "volume", "devices", "transfer", "playItem", "resumeFromWatch":
            if webAlive { askWeb(message, reply: answer) } else { nativeFallback(command, message, reply: answer) }
        default:
            answer(["error": "Commande inconnue"])
        }
    }

    private func askWeb(_ message: [String: Any], reply: @escaping ([String: Any]) -> Void) {
        let id = UUID().uuidString
        pending[id] = reply
        var data = message
        data["requestId"] = id
        notifyListeners("command", data: data)
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.replyTimeout) { [weak self] in
            self?.pending.removeValue(forKey: id)?(["error": "L’iPhone n’a pas répondu"])
        }
    }

    // App en arrière-plan : seules les commandes qui se font sans la page partent d'ici.
    private func nativeFallback(_ command: String, _ message: [String: Any], reply: @escaping ([String: Any]) -> Void) {
        let remote = NativePlayerPlugin.shared?.watchSnapshot()["remote"] as? Bool ?? false
        switch command {
        case "volume":
            guard remote, let value = message["value"] as? Double else { return reply(["error": "Volume réglable avec l’iPhone"]) }
            extras["volume"] = value
            spotify("PUT", "/me/player/volume", query: ["volume_percent": String(Int(max(0, min(1, value)) * 100))]) { ok in reply(ok ? [:] : ["error": "Volume refusé"]) }
        case "like":
            guard let id = NativePlayerPlugin.shared?.watchSnapshot()["id"] as? String else { return reply(["error": "Aucun titre"]) }
            let liked = !(message["liked"] as? Bool ?? false)
            spotify(liked ? "PUT" : "DELETE", "/me/library", query: ["uris": "spotify:track:\(id)"]) { [weak self] ok in
                if ok { self?.extras["liked"] = liked; self?.extras["trackId"] = id }
                reply(ok ? ["liked": liked] : ["error": "Like refusé"])
            }
        case "devices":
            spotifyJSON("/me/player/devices") { json in
                let devices = (json?["devices"] as? [[String: Any]] ?? []).compactMap { device -> [String: Any]? in
                    guard let id = device["id"] as? String else { return nil }
                    return ["id": id, "name": device["name"] as? String ?? "Appareil", "type": device["type"] as? String ?? "", "active": device["is_active"] as? Bool ?? false]
                }
                let phone: [String: Any] = ["id": "local", "name": "Cet iPhone", "type": "Smartphone", "active": !remote]
                reply(json == nil ? ["error": "Appareils illisibles"] : ["devices": [phone] + devices])
            }
        case "playItem":
            guard remote else { return reply(["error": "Ouvre SpotiRust sur l’iPhone pour lancer la lecture ici"]) }
            guard let uri = message["uri"] as? String, !uri.isEmpty else { return reply(["error": "Rien à lire ici"]) }
            var body: [String: Any] = ["context_uri": uri]
            if uri.hasPrefix("spotify:track:") {
                let uris = (message["uris"] as? [String]).flatMap { $0.isEmpty ? nil : $0 } ?? [uri]
                body = ["uris": uris, "offset": ["uri": uri]]
            }
            spotify("PUT", "/me/player/play", body: body) { ok in
                guard ok else { return reply(["error": "Lecture refusée"]) }
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { NativePlayerPlugin.shared?.refreshRemote(minInterval: 0) { _ in reply([:]) } }
            }
        case "resumeFromWatch":
            reply(["error": "Ouvre SpotiRust sur l’iPhone pour reprendre la lecture ailleurs"])
        case "transfer":
            if message["id"] as? String == "watch" { return reply(["error": "Ouvre SpotiRust sur l’iPhone pour envoyer la musique sur la montre"]) }
            guard let id = message["id"] as? String, id != "local" else { return reply(["error": "Ouvre SpotiRust sur l’iPhone pour y reprendre la lecture"]) }
            let player = NativePlayerPlugin.shared
            let settle = { (ok: Bool) in
                guard ok else { return reply(["error": "Transfert refusé"]) }
                // Spotify met un instant à basculer : on relit pour renvoyer le vrai appareil à la montre.
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { player?.refreshRemote(minInterval: 0) { _ in reply([:]) } ?? reply([:]) }
            }
            // Le son joue sur l'iPhone, pas sur Spotify : on envoie le titre et la suite à l'appareil choisi.
            if !remote, let handoff = player?.localHandoff() {
                let body: [String: Any] = ["uris": handoff.uris, "offset": ["position": 0], "position_ms": Int(handoff.position * 1000)]
                spotify("PUT", "/me/player/play", query: ["device_id": id], body: body) { [weak self] ok in
                    if ok, let self, let token = self.token { player?.adoptRemote(token: token, expiry: self.tokenExpiry) }
                    settle(ok)
                }
            } else {
                spotify("PUT", "/me/player", body: ["device_ids": [id], "play": true], done: settle)
            }
        default:
            reply(["error": "Commande inconnue"])
        }
    }

    private func request(_ method: String, _ path: String, query: [String: String] = [:], body: [String: Any]? = nil) -> URLRequest? {
        guard let token, Date() < tokenExpiry, var components = URLComponents(string: "https://api.spotify.com/v1" + path) else { return nil }
        if !query.isEmpty { components.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) } }
        guard let url = components.url else { return nil }
        var request = URLRequest(url: url, timeoutInterval: 10)
        request.httpMethod = method
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if method != "GET" {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = (try? JSONSerialization.data(withJSONObject: body ?? [:])) ?? Data("{}".utf8)
        }
        return request
    }

    private func spotify(_ method: String, _ path: String, query: [String: String] = [:], body: [String: Any]? = nil, done: @escaping (Bool) -> Void) {
        guard let request = request(method, path, query: query, body: body) else { return done(false) }
        URLSession.shared.dataTask(with: request) { _, response, _ in
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            DispatchQueue.main.async { done((200..<300).contains(status)) }
        }.resume()
    }

    private func spotifyJSON(_ path: String, done: @escaping ([String: Any]?) -> Void) {
        guard let request = request("GET", path) else { return done(nil) }
        URLSession.shared.dataTask(with: request) { data, response, _ in
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let json = (200..<300).contains(status) ? data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } : nil
            DispatchQueue.main.async { done(json) }
        }.resume()
    }

    // MARK: WCSessionDelegate

    public func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        if let error { print("Montre : session non activée (\(error.localizedDescription))") }
        schedulePush()
    }

    public func sessionDidBecomeInactive(_ session: WCSession) {}

    public func sessionDidDeactivate(_ session: WCSession) {
        WCSession.default.activate()
    }

    public func sessionReachabilityDidChange(_ session: WCSession) {
        if session.isReachable { schedulePush() }
    }
}

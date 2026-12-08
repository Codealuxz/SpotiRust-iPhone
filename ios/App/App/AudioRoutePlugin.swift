import UIKit
import AVFoundation
import AVKit
import Capacitor

// Sortie audio de l'iPhone (haut-parleur, AirPods, AirPlay) : nom de la sortie en cours et sélecteur système.
@objc(AudioRoutePlugin)
public class AudioRoutePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AudioRoutePlugin"
    public let jsName = "AudioRoute"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "current", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "show", returnType: CAPPluginReturnPromise)
    ]

    private var picker: AVRoutePickerView?

    override public func load() {
        NotificationCenter.default.addObserver(self, selector: #selector(routeChanged), name: AVAudioSession.routeChangeNotification, object: nil)
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    @objc private func routeChanged(_ notification: Notification) {
        notifyListeners("routeChange", data: Self.describe())
    }

    private static func describe() -> [String: Any] {
        let output = AVAudioSession.sharedInstance().currentRoute.outputs.first
        return ["name": output?.portName ?? "", "kind": kind(of: output?.portType)]
    }

    private static func kind(of port: AVAudioSession.Port?) -> String {
        switch port {
        case .builtInSpeaker?, .builtInReceiver?: return "phone"
        case .bluetoothA2DP?, .bluetoothLE?, .bluetoothHFP?: return "headphones"
        case .airPlay?: return "airplay"
        case .HDMI?: return "display"
        case .carAudio?: return "car"
        default: return "wired"
        }
    }

    @objc func current(_ call: CAPPluginCall) {
        call.resolve(Self.describe())
    }

    // Apple n'expose pas d'API pour ouvrir ce sélecteur : on déclenche le bouton d'un AVRoutePickerView invisible, posé dans la vue.
    @objc func show(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self, let view = self.bridge?.viewController?.view else {
                call.reject("Vue indisponible")
                return
            }
            let picker = self.picker ?? AVRoutePickerView(frame: CGRect(x: view.bounds.midX - 22, y: view.bounds.maxY - 88, width: 44, height: 44))
            if picker.superview == nil {
                picker.alpha = 0.011
                picker.isUserInteractionEnabled = false
                picker.prioritizesVideoDevices = false
                view.addSubview(picker)
                self.picker = picker
            }
            guard let button = picker.subviews.compactMap({ $0 as? UIButton }).first else {
                call.reject("Sélecteur de sortie indisponible")
                return
            }
            button.sendActions(for: .touchUpInside)
            call.resolve()
        }
    }
}

import UIKit
import Capacitor

// Contrôleur de l'app : enregistre les plugins locaux (doc Capacitor « Custom Native iOS Code »).
class AppViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(AudioRoutePlugin())
        bridge?.registerPluginInstance(NativePlayerPlugin())
        bridge?.registerPluginInstance(TabBarPlugin())
        bridge?.registerPluginInstance(WatchPlugin())
    }
}

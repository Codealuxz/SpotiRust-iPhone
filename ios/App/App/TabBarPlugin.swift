import UIKit
import Capacitor

// Barre d'onglets UIKit posée par-dessus la WebView : sur iOS 26 et plus, le système la dessine en Liquid Glass.
@objc(TabBarPlugin)
public class TabBarPlugin: CAPPlugin, CAPBridgedPlugin, UITabBarDelegate {
    public let identifier = "TabBarPlugin"
    public let jsName = "TabBar"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "show", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "select", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setHidden", returnType: CAPPluginReturnPromise)
    ]

    private var tabBar: UITabBar?
    private var ids: [String] = []
    private var hidden = false

    @objc func show(_ call: CAPPluginCall) {
        let entries = call.getArray("items", JSObject.self) ?? []
        let selected = call.getString("selected")
        let tint = call.getString("tint")
        DispatchQueue.main.async {
            guard let host = self.bridge?.viewController?.view else {
                call.reject("Vue indisponible")
                return
            }
            let bar = self.tabBar ?? self.makeBar(in: host)
            self.ids = entries.map { $0["id"] as? String ?? "" }
            bar.items = entries.enumerated().map { index, entry in
                let title = entry["title"] as? String
                let symbol = entry["symbol"] as? String ?? "circle"
                let item = UITabBarItem(title: title, image: UIImage(systemName: symbol), selectedImage: UIImage(systemName: entry["selectedSymbol"] as? String ?? symbol))
                item.tag = index
                return item
            }
            if let tint, let color = UIColor(hex: tint) {
                bar.tintColor = color
                let appearance = bar.standardAppearance
                for layout in [appearance.stackedLayoutAppearance, appearance.inlineLayoutAppearance, appearance.compactInlineLayoutAppearance] {
                    layout.selected.iconColor = color
                    layout.selected.titleTextAttributes = [.foregroundColor: color]
                }
                bar.standardAppearance = appearance
                bar.scrollEdgeAppearance = appearance
            }
            bar.selectedItem = bar.items?.first { self.ids[$0.tag] == selected } ?? bar.items?.first
            host.layoutIfNeeded()
            call.resolve(["height": bar.frame.height - host.safeAreaInsets.bottom])
        }
    }

    @objc func select(_ call: CAPPluginCall) {
        let id = call.getString("id")
        DispatchQueue.main.async {
            guard let bar = self.tabBar, let index = self.ids.firstIndex(of: id ?? "") else { return call.resolve() }
            bar.selectedItem = bar.items?[index]
            call.resolve()
        }
    }

    @objc func setHidden(_ call: CAPPluginCall) {
        let value = call.getBool("hidden") ?? false
        DispatchQueue.main.async {
            guard let bar = self.tabBar, value != self.hidden else { return call.resolve() }
            self.hidden = value
            let offset = bar.frame.height + 12
            if !value { bar.isHidden = false }
            let animator = UIViewPropertyAnimator(duration: 0.32, dampingRatio: 0.9) {
                bar.alpha = value ? 0 : 1
                bar.transform = value ? CGAffineTransform(translationX: 0, y: offset) : .identity
            }
            animator.addCompletion { _ in if self.hidden { bar.isHidden = true } }
            animator.startAnimation()
            call.resolve()
        }
    }

    private func makeBar(in host: UIView) -> UITabBar {
        let bar = UITabBar()
        bar.delegate = self
        bar.overrideUserInterfaceStyle = .dark
        bar.translatesAutoresizingMaskIntoConstraints = false
        host.addSubview(bar)
        NSLayoutConstraint.activate([
            bar.leadingAnchor.constraint(equalTo: host.leadingAnchor),
            bar.trailingAnchor.constraint(equalTo: host.trailingAnchor),
            bar.bottomAnchor.constraint(equalTo: host.bottomAnchor)
        ])
        tabBar = bar
        return bar
    }

    public func tabBar(_ tabBar: UITabBar, didSelect item: UITabBarItem) {
        guard ids.indices.contains(item.tag) else { return }
        notifyListeners("select", data: ["id": ids[item.tag]])
    }
}

private extension UIColor {
    convenience init?(hex: String) {
        let digits = hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))
        guard digits.count == 6, let value = UInt32(digits, radix: 16) else { return nil }
        self.init(red: CGFloat((value >> 16) & 0xFF) / 255, green: CGFloat((value >> 8) & 0xFF) / 255, blue: CGFloat(value & 0xFF) / 255, alpha: 1)
    }
}

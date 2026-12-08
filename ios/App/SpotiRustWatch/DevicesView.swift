import SwiftUI

struct DevicesView: View {
    @EnvironmentObject private var link: PhoneLink
    @Environment(\.dismiss) private var dismiss
    @State private var devices: [WatchDevice] = []
    @State private var loading = true
    @State private var switching: String?

    var body: some View {
        List {
            if loading {
                ProgressView().frame(maxWidth: .infinity)
            } else if devices.isEmpty {
                Text(link.reachable ? "Aucun appareil trouvé" : "iPhone injoignable")
                    .foregroundStyle(Palette.muted)
            } else {
                ForEach(devices) { device in
                    Button {
                        Task { await choose(device) }
                    } label: {
                        HStack {
                            Image(systemName: Self.symbol(for: device))
                                .foregroundStyle(device.active ? link.accent : .white)
                                .frame(width: 22)
                            Text(device.name)
                                .lineLimit(2)
                                .foregroundStyle(device.active ? link.accent : .white)
                            Spacer(minLength: 0)
                            if switching == device.id { ProgressView().frame(width: 18) }
                            else if device.active { Image(systemName: "checkmark").foregroundStyle(link.accent) }
                        }
                    }
                    .disabled(switching != nil)
                }
            }
        }
        .navigationTitle("Lecture sur")
        .task { await load() }
    }

    private func load() async {
        loading = true
        devices = await link.devices()
        loading = false
    }

    private func choose(_ device: WatchDevice) async {
        guard !device.active else { return dismiss() }
        switching = device.id
        let done = await link.transfer(to: device)
        switching = nil
        if done { dismiss() }
    }

    static func symbol(for device: WatchDevice) -> String {
        switch device.type.lowercased() {
        case "computer": return "desktopcomputer"
        case "smartphone": return "iphone"
        case "watch": return "applewatch"
        case "tablet": return "ipad"
        case "tv": return "tv"
        case "speaker", "avr", "stb": return "hifispeaker.fill"
        default: return "speaker.wave.2.fill"
        }
    }
}

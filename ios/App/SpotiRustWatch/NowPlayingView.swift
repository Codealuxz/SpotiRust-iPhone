import SwiftUI

struct NowPlayingView: View {
    @EnvironmentObject private var link: PhoneLink
    @State private var crown: Double = 0.5
    @State private var showVolume = false
    @State private var hideVolume: Task<Void, Never>?

    var body: some View {
        VStack(spacing: 6) {
            if !link.reachable { unreachable }
            header
            progress
            controls
            footer
        }
        .padding(.horizontal, 4)
        .overlay(alignment: .trailing) { if showVolume { volumeGauge } }
        .overlay(alignment: .bottom) { noticeBanner }
        .focusable(link.now.canVolume)
        .digitalCrownRotation($crown, from: 0, through: 1, by: 0.02, sensitivity: .low, isContinuous: false, isHapticFeedbackEnabled: true)
        .onChange(of: crown) { _, value in
            guard link.now.canVolume, abs(value - (link.now.volume ?? value)) > 0.001 else { return }
            link.setVolume(value)
            flashVolume()
        }
        .onChange(of: link.now.volume) { _, value in
            if let value, !showVolume { crown = value }
        }
        .animation(.spring(response: 0.3, dampingFraction: 0.85), value: link.now)
        .animation(.easeOut(duration: 0.2), value: link.reachable)
    }

    private var unreachable: some View {
        Label("iPhone injoignable", systemImage: "iphone.slash")
            .font(.footnote.weight(.semibold))
            .foregroundStyle(.orange)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 4)
            .background(.orange.opacity(0.15), in: Capsule())
            .transition(.move(edge: .top).combined(with: .opacity))
    }

    private var header: some View {
        HStack(spacing: 8) {
            artwork
            VStack(alignment: .leading, spacing: 1) {
                Text(link.hasTrack ? link.now.title : "Rien en lecture")
                    .font(.headline)
                    .lineLimit(1)
                Text(link.hasTrack ? link.now.artist : "Lance un titre sur l’iPhone ou le PC")
                    .font(.footnote)
                    .foregroundStyle(Palette.muted)
                    .lineLimit(link.hasTrack ? 1 : 2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var artwork: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 8).fill(Palette.panel)
            if let art = link.art {
                Image(uiImage: art).resizable().scaledToFill().transition(.opacity)
            } else {
                Image(systemName: "music.note").foregroundStyle(Palette.muted)
            }
        }
        .frame(width: 44, height: 44)
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .animation(.easeOut(duration: 0.25), value: link.art)
    }

    private var progress: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let elapsed = link.now.elapsed(at: context.date)
            let total = max(link.now.duration, 1)
            VStack(spacing: 2) {
                GeometryReader { proxy in
                    ZStack(alignment: .leading) {
                        Capsule().fill(Color.white.opacity(0.15))
                        Capsule().fill(link.accent).frame(width: proxy.size.width * min(1, elapsed / total))
                    }
                }
                .frame(height: 4)
                HStack {
                    Text(Self.time(elapsed))
                    Spacer()
                    Text("-" + Self.time(max(0, link.now.duration - elapsed)))
                }
                .font(.system(size: 11, design: .monospaced))
                .foregroundStyle(Palette.muted)
            }
        }
        .opacity(link.hasTrack ? 1 : 0.3)
    }

    private var controls: some View {
        HStack {
            ControlButton(symbol: "backward.fill", label: "Titre précédent", size: 18) { link.command("previous") }
            Spacer(minLength: 0)
            ControlButton(symbol: link.now.playing ? "pause.fill" : "play.fill", label: link.now.playing ? "Pause" : "Lecture", size: 24, prominent: true) { link.command("toggle") }
            Spacer(minLength: 0)
            ControlButton(symbol: "forward.fill", label: "Titre suivant", size: 18) { link.command("next") }
        }
        .disabled(!link.reachable || !link.hasTrack)
    }

    private var footer: some View {
        HStack(spacing: 6) {
            NavigationLink {
                DevicesView()
            } label: {
                Label(link.now.device.isEmpty ? "Appareil" : link.now.device, systemImage: link.now.remote ? "hifispeaker.fill" : (link.player.active ? "applewatch" : "iphone"))
                    .font(.footnote)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .buttonStyle(.plain)
            .foregroundStyle(link.accent)
            .disabled(!link.reachable)

            Button { link.toggleLike() } label: {
                Image(systemName: link.now.liked == true ? "checkmark.circle.fill" : "plus.circle")
                    .font(.system(size: 22))
                    .foregroundStyle(link.now.liked == true ? link.accent : .white)
                    .contentTransition(.symbolEffect(.replace))
            }
            .buttonStyle(.plain)
            .accessibilityLabel(link.now.liked == true ? "Enregistrer dans une playlist" : "Enregistrer dans Titres likés")
            .disabled(!link.reachable || !link.hasTrack)
        }
    }

    private var volumeGauge: some View {
        Gauge(value: link.now.volume ?? crown) { Image(systemName: "speaker.wave.2.fill") }
            .gaugeStyle(.accessoryCircularCapacity)
            .tint(link.accent)
            .scaleEffect(0.7)
            .transition(.scale.combined(with: .opacity))
    }

    @ViewBuilder private var noticeBanner: some View {
        if let notice = link.notice {
            Text(notice)
                .font(.caption2.weight(.semibold))
                .multilineTextAlignment(.center)
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .background(Palette.panel, in: Capsule())
                .transition(.move(edge: .bottom).combined(with: .opacity))
                .task(id: notice) {
                    try? await Task.sleep(for: .seconds(2.5))
                    withAnimation { link.notice = nil }
                }
        }
    }

    private func flashVolume() {
        withAnimation(.easeOut(duration: 0.15)) { showVolume = true }
        hideVolume?.cancel()
        hideVolume = Task {
            try? await Task.sleep(for: .seconds(1.2))
            guard !Task.isCancelled else { return }
            withAnimation(.easeOut(duration: 0.25)) { showVolume = false }
        }
    }

    static func time(_ seconds: Double) -> String {
        let total = Int(seconds.rounded(.down))
        return String(format: "%d:%02d", total / 60, total % 60)
    }
}

struct ControlButton: View {
    let symbol: String
    let label: String
    let size: CGFloat
    var prominent = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: size, weight: .semibold))
                .foregroundStyle(prominent ? Color.black : .white)
                .frame(width: prominent ? 50 : 38, height: prominent ? 50 : 38)
                .background(prominent ? AnyShapeStyle(.tint) : AnyShapeStyle(Palette.panel), in: Circle())
                .contentTransition(.symbolEffect(.replace))
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel(label)
    }
}

struct PressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.92 : 1)
            .animation(.spring(response: 0.2, dampingFraction: 0.7), value: configuration.isPressed)
    }
}

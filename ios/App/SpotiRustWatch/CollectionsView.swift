import SwiftUI

struct HomeView: View {
    @EnvironmentObject private var link: PhoneLink
    @Binding var page: WatchPage

    var body: some View {
        CollectionList(title: "Accueil", page: $page, empty: "Rien d’écouté récemment") {
            ForEach(link.home) { shelf in
                Section(shelf.title) {
                    ForEach(shelf.items) { item in ItemRow(item: item, shelf: shelf, page: $page) }
                }
            }
        }
    }
}

struct LibraryView: View {
    @EnvironmentObject private var link: PhoneLink
    @Binding var page: WatchPage

    var body: some View {
        CollectionList(title: "Bibliothèque", page: $page, empty: "Bibliothèque vide") {
            ForEach(link.library) { item in ItemRow(item: item, shelf: nil, page: $page) }
        }
    }
}

private struct CollectionList<Content: View>: View {
    @EnvironmentObject private var link: PhoneLink
    let title: String
    @Binding var page: WatchPage
    let empty: String
    @ViewBuilder let content: () -> Content

    var body: some View {
        List {
            if link.libraryLoaded {
                content()
            } else if link.libraryLoading {
                ProgressView().frame(maxWidth: .infinity)
            } else {
                Text(link.reachable ? empty : "iPhone injoignable").foregroundStyle(Palette.muted)
                Button("Réessayer") { Task { await link.loadLibrary(force: true) } }
            }
        }
        .navigationTitle(title)
        .task { await link.loadLibrary() }
        .refreshable { await link.loadLibrary(force: true) }
    }
}

private struct ItemRow: View {
    @EnvironmentObject private var link: PhoneLink
    let item: WatchItem
    let shelf: WatchShelf?
    @Binding var page: WatchPage
    @State private var starting = false

    var body: some View {
        Button {
            Task {
                starting = true
                let done = await link.play(item, in: shelf)
                starting = false
                if done { withAnimation(.easeOut(duration: 0.3)) { page = .playing } }
            }
        } label: {
            HStack(spacing: 8) {
                artwork
                VStack(alignment: .leading, spacing: 1) {
                    Text(item.name).font(.footnote.weight(.semibold)).lineLimit(1)
                    Text(item.subtitle).font(.caption2).foregroundStyle(Palette.muted).lineLimit(1)
                }
                Spacer(minLength: 0)
                if starting { ProgressView().frame(width: 16) }
            }
        }
        .disabled(starting || !link.reachable)
    }

    @ViewBuilder private var artwork: some View {
        let shape = RoundedRectangle(cornerRadius: item.kind == "track" ? 4 : 6)
        Group {
            if item.kind == "liked" {
                Image(systemName: "heart.fill").font(.system(size: 14, weight: .bold)).foregroundStyle(.black)
                    .frame(maxWidth: .infinity, maxHeight: .infinity).background(.tint)
            } else {
                AsyncImage(url: item.image) { image in
                    image.resizable().scaledToFill()
                } placeholder: {
                    Palette.panel.overlay(Image(systemName: "music.note").foregroundStyle(Palette.muted))
                }
            }
        }
        .frame(width: 34, height: 34)
        .clipShape(shape)
    }
}

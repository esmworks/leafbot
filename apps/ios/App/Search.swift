import OrbKit
import SwiftUI

/// Search over the person's messages and the bots' answers. A tapped result is handed to `open`, which opens its chat
/// and has it scroll to the message.
struct SearchView: View {
    let store: ChatStore
    let api: Api
    let open: (MessageHit) -> Void
    /// What the bot list's search held when the person asked to look in the messages too.
    var initial = ""
    @State private var query = ""
    @State private var state = SearchState.idle
    @FocusState private var focused: Bool

    /// What the page shows below the field.
    enum SearchState: Equatable {
        case idle
        case searching
        case found([MessageHit])
        case failed(String)
    }

    var body: some View {
        VStack(spacing: 0) {
            field
            results
        }
        .background(Palette.background)
        .pageBar(String(localized: "Search"))
        .onAppear {
            if query.isEmpty { query = initial }
            focused = true
        }
        // Each change of the text starts over: the previous request is cancelled with its task, and a pause of a
        // third of a second lets the person finish a word before the server is asked.
        .task(id: query) { await search(query) }
    }

    var field: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(Palette.mutedText)
            TextField("Search messages", text: $query)
                .font(.system(size: 17))
                .focused($focused)
                .autocorrectionDisabled()
                .submitLabel(.search)
            if !query.isEmpty {
                Button("Clear", systemImage: "xmark.circle.fill") { query = "" }
                    .labelStyle(.iconOnly)
                    .foregroundStyle(Palette.mutedText)
            }
        }
        .padding(.horizontal, 14)
        .frame(height: 40)
        .background(Palette.card, in: RoundedRectangle(cornerRadius: 20))
        .overlay(RoundedRectangle(cornerRadius: 20).stroke(Palette.border, lineWidth: 1))
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
    }

    @ViewBuilder var results: some View {
        switch state {
        case .idle:
            message("Search what you or your bots wrote.", symbol: "magnifyingglass")
        case .searching:
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        case .failed(let problem):
            message("Could not search: \(problem)", symbol: "exclamationmark.triangle")
        case .found(let hits) where hits.isEmpty:
            message("No messages found.", symbol: "text.magnifyingglass")
        case .found(let hits):
            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(hits, id: \.message) { hit in
                        Button { open(hit) } label: { SearchRow(hit: hit, store: store) }
                            .buttonStyle(Pressed(shape: RoundedRectangle(cornerRadius: 16)))
                    }
                }
                .padding(.horizontal, 12)
                .padding(.bottom, 24)
            }
            .scrollDismissesKeyboard(.immediately)
        }
    }

    func message(_ text: LocalizedStringKey, symbol: String) -> some View {
        VStack(spacing: 12) {
            Image(systemName: symbol).font(.system(size: 28)).foregroundStyle(Palette.mutedText)
            Text(text).font(.system(size: 16)).foregroundStyle(Palette.mutedText).multilineTextAlignment(.center)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    func search(_ text: String) async {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else {
            state = .idle
            return
        }
        do {
            try await Task.sleep(for: .milliseconds(300))
            state = .searching
            let hits = try await api.search(words, limit: 30)
            // A newer text cancelled this one while the answer came; the newer one shows its own.
            if !Task.isCancelled { state = .found(hits) }
        } catch is CancellationError {
        } catch {
            if !Task.isCancelled { state = .failed(error.localizedDescription) }
        }
    }
}

/// One result: the chat's bot, its name, the words around the match with the match in bold, and when it was written.
struct SearchRow: View {
    let hit: MessageHit
    let store: ChatStore

    var chat: Chat? { store.chats.first { $0.id == hit.chat } }
    var bot: Bot? { chat.flatMap { c in store.bots.first { $0.id == c.bot } } }
    /// A group is named by its title; any other chat by its bot.
    var title: String {
        if let chat, chat.group != nil { return chat.title }
        return bot?.name ?? chat?.title ?? String(localized: "Chat")
    }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            if let bot, chat?.group == nil {
                BotAvatar(id: bot.id, name: bot.name, avatar: bot.avatar, color: bot.color, size: 40)
            } else {
                Image(systemName: "person.3.fill").font(.system(size: 16)).frame(width: 40, height: 40)
                    .background(Palette.muted, in: Circle())
                    .foregroundStyle(Palette.foreground)
            }
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 8) {
                    Text(verbatim: title).font(.system(size: 17, weight: .semibold)).foregroundStyle(Palette.foreground).lineLimit(1)
                    Spacer(minLength: 4)
                    Text(verbatim: shortTime(hit.createdAt)).font(.system(size: 14)).foregroundStyle(Palette.mutedText)
                }
                Text(emphasised(hit.snippet, matched: hit.matched))
                    .font(.system(size: 15))
                    .foregroundStyle(Palette.mutedText)
                    .lineLimit(3)
                    .multilineTextAlignment(.leading)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(RoundedRectangle(cornerRadius: 16))
    }
}

/// `snippet` with the words the server found lit: each of `matched`'s words in bold and in the main text colour, wherever
/// it stands, however its letters are cased or accented.
func emphasised(_ snippet: String, matched: String?) -> AttributedString {
    var text = AttributedString(snippet)
    for word in (matched ?? "").split(whereSeparator: \.isWhitespace) {
        var from = snippet.startIndex
        while from < snippet.endIndex,
              let found = snippet.range(of: word, options: [.caseInsensitive, .diacriticInsensitive], range: from..<snippet.endIndex) {
            if let lower = AttributedString.Index(found.lowerBound, within: text), let upper = AttributedString.Index(found.upperBound, within: text) {
                text[lower..<upper].font = .system(size: 15, weight: .bold)
                text[lower..<upper].foregroundColor = Palette.foreground
            }
            from = found.upperBound
        }
    }
    return text
}

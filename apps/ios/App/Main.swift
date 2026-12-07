import OrbKit
import SwiftUI

/// The bots, their chats and a chat, over one connection to the server.
struct MainView: View {
    let credentials: Credentials
    let signOut: () -> Void
    let forget: (Credentials) -> Void
    @State private var store = ChatStore()
    @State private var connection: Feed?
    @State private var api: Api?
    @State private var me: Person?
    @State private var people: [PersonInfo] = []
    @State private var path: [Route] = []
    @State private var showSkills = false
    @State private var suggestions: [SkillSuggestion] = []
    @State private var problem: String?

    enum Route: Hashable {
        case chat(String)
        /// What a bot is, who it is shared with and what it remembers.
        case panel(String)
        case settings
    }

    var body: some View {
        NavigationStack(path: $path) {
            BotList(
                store: store,
                me: me,
                server: credentials.endpoint?.base.host() ?? credentials.url,
                ready: api != nil,
                suggestions: suggestions.count,
                problem: problem,
                openBot: open(bot:),
                openChat: { path.append(.chat($0)) },
                showSkills: { showSkills = true },
                showSettings: { path.append(.settings) }
            )
            .toolbar(.hidden, for: .navigationBar)
            // The chats' destination exists from here on, so a chat tapped before it can open now.
            .onAppear { openTapped() }
            .navigationDestination(for: Route.self) { route in
                switch route {
                case .chat(let id):
                    if let api, let me {
                        ChatView(
                            store: store, api: api, me: me,
                            openChat: { path.append(.chat($0)) },
                            switchChat: { replaceTop(with: .chat($0)) },
                            newChat: newChat(bot:),
                            openPanel: { path.append(.panel($0)) }
                        )
                        .id(id)
                        .onAppear {
                            open(chat: id)
                            Notices.shared.visibleChat = id
                        }
                        .onDisappear { if Notices.shared.visibleChat == id { Notices.shared.visibleChat = nil } }
                    }
                case .panel(let id):
                    if let api, let me, let bot = store.bots.first(where: { $0.id == id }) {
                        BotPanel(bot: bot, api: api, me: me, people: people, routines: store.routines.filter { $0.bot == id })
                    }
                case .settings:
                    SettingsView(credentials: credentials, me: me) {
                        connection?.stop()
                        signOut()
                    }
                }
            }
            .sheet(isPresented: $showSkills) {
                if let api, let me {
                    SkillsView(store: store, api: api, me: me, suggestions: suggestions) { await refreshSuggestions() }
                }
            }
        }
        .tint(Palette.foreground)
        .task { await connect() }
        .onChange(of: Notices.shared.token) {
            if let api { Task { await Notices.shared.register(with: api) } }
        }
        .onChange(of: Notices.shared.opened) { openTapped() }
        .onChange(of: store.skillSuggestionsChanges) { Task { await refreshSuggestions() } }
        // The socket's task outlives the view; a phone paired again must not keep the old key's connection.
        .onDisappear { connection?.stop() }
    }

    func connect() async {
        guard let endpoint = credentials.endpoint else {
            store.problem = String(localized: "The address could not be read.")
            return
        }
        let api = Api(endpoint: endpoint)
        while !Task.isCancelled {
            do {
                let state = try await api.state()
                store.setCatalog(bots: state.bots, groups: state.groups ?? [], chats: state.chats, routines: state.routines ?? [])
                me = state.me
                people = state.people ?? []
                self.api = api
                restart()
                Task { await refreshSuggestions() }
                Task {
                    await Notices.shared.ask()
                    await Notices.shared.register(with: api)
                }
                return
            } catch {
                if (error as? ServerError)?.unauthorized == true {
                    forget(credentials)
                    return
                }
                store.problem = error.localizedDescription
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }

    /// The skills bots proposed, read again; a server that does not know them has nothing to show.
    func refreshSuggestions() async {
        guard let api else { return }
        if let list = try? await api.skillSuggestions() { suggestions = list }
    }

    /// A tapped notice's chat, once the bot list is up; until then it waits.
    func openTapped() {
        guard api != nil, let chat = Notices.shared.opened else { return }
        Notices.shared.opened = nil
        path = [.chat(chat)]
    }

    /// A bot opens on its chat with the latest word, as a messenger does; a bot with none gets one.
    func open(bot: Bot) {
        if let chat = latestChat(of: bot.id) {
            path.append(.chat(chat))
        } else {
            newChat(bot: bot.id)
        }
    }

    func latestChat(of bot: String) -> String? {
        let chats = store.chats(of: bot).enumerated().filter { $0.element.archived != true && $0.element.routine == nil }
        // Newest word first; among chats with none, the newest made, as the server lists them.
        return chats.max { a, b in
            let (ta, tb) = (store.latest[a.element.id]?.createdAt ?? 0, store.latest[b.element.id]?.createdAt ?? 0)
            return ta != tb ? ta < tb : a.offset > b.offset
        }?.element.id ?? store.chats(of: bot).first?.id
    }

    func newChat(bot: String) {
        guard let api else { return }
        Task {
            do {
                let chat = try await api.newChat(bot: bot)
                problem = nil
                if case .chat? = path.last { replaceTop(with: .chat(chat.id)) } else { path.append(.chat(chat.id)) }
            } catch {
                problem = String(localized: "Could not start a chat: \(error.localizedDescription)")
            }
        }
    }

    /// Another chat in the open one's place, so back still leads to the list.
    func replaceTop(with route: Route) {
        if path.isEmpty { path.append(route) } else { path[path.count - 1] = route }
    }

    /// A chat's history comes from the feed, from the start; so opening another chat connects again.
    func open(chat: String) {
        guard store.chat != chat else { return }
        store.select(chat: chat)
        restart()
    }

    func restart() {
        guard let endpoint = credentials.endpoint else { return }
        connection?.stop()
        let refused = credentials
        let c = Feed(endpoint: endpoint, store: store) { forget(refused) }
        connection = c
        c.start()
    }
}

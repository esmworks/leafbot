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
                            switchChat: { put(chat: $0) },
                            newChat: newChat(bot:),
                            openPanel: { path.append(.panel($0)) }
                        )
                        // A chat put in this one's place keeps this view, so it takes the chat the path now ends with.
                        .id(store.chat ?? id)
                        .onAppear {
                            let shown = shownChat ?? id
                            open(chat: shown)
                            Notices.shared.visibleChat = shown
                        }
                        .onDisappear {
                            // A chat opened over this one, or back to one under it, keeps the chat shown;
                            // its own appearing has opened it, whichever of the two the stack runs first.
                            guard shownChat == nil else { return }
                            if let chat = store.chat { store.hide(chat: chat) }
                            Notices.shared.visibleChat = nil
                        }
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
                store.setCatalog(bots: state.bots, groups: state.groups ?? [], chats: state.chats, routines: state.routines ?? [], places: state.places ?? [])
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
        // The chat at the bottom of the stack stays the same view, so the tapped chat is opened here.
        path = [.chat(chat)]
        open(chat: chat)
        Notices.shared.visibleChat = chat
    }

    /// A bot opens on its chat with the latest word, as a messenger does; a bot with none gets one.
    func open(bot: Bot) {
        if let chat = latestChat(of: bot.id) {
            path.append(.chat(chat))
        } else {
            newChat(bot: bot.id)
        }
    }

    /// The chat whose words the bot's row shows.
    func latestChat(of bot: String) -> String? {
        listedChats(store, bot: bot).first?.id ?? store.chats(of: bot).first?.id
    }

    func newChat(bot: String) {
        guard let api else { return }
        Task {
            do {
                let chat = try await api.newChat(bot: bot)
                problem = nil
                if case .chat? = path.last { put(chat: chat.id) } else { path.append(.chat(chat.id)) }
            } catch {
                problem = String(localized: "Could not start a chat: \(error.localizedDescription)")
            }
        }
    }

    /// The chat the path ends with, when it ends with one.
    var shownChat: String? {
        if case .chat(let id)? = path.last { id } else { nil }
    }

    /// Another chat in the open one's place, so back still leads to the list. The stack keeps the view
    /// already at that place rather than building one for the new value, so the chat is opened here.
    func put(chat: String) {
        if path.isEmpty { path.append(.chat(chat)); return }
        path[path.count - 1] = .chat(chat)
        open(chat: chat)
        Notices.shared.visibleChat = chat
    }

    /// A chat's history comes from the feed, from the start; so opening another chat connects again.
    func open(chat: String) {
        let again = store.chat == chat
        // The same chat opened again is on screen again, so its new words are read.
        store.select(chat: chat)
        if !again { restart() }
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

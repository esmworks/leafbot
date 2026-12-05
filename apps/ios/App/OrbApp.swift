import OrbKit
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// The device's key to its server lives in the Keychain. It comes from pairing: the QR code the desktop shows, or
/// the same link opened or pasted (`openrustbot://pair?...`). Typing the address and the owner's access key is the
/// fallback. Launch arguments `-serverURL` and `-accessKey` set them too, for the simulator.
@main
struct OrbApp: App {
    @UIApplicationDelegateAdaptor(PushDelegate.self) private var delegate
    @State private var credentials: Credentials? = CredentialStore.load() ?? OrbApp.fromLaunchArguments()
    @State private var pairing: String?
    /// A pair link opened while already paired waits here until the person agrees to switch.
    @State private var switching: PairCode?

    var body: some Scene {
        WindowGroup {
            Group {
                if let credentials {
                    MainView(credentials: credentials, signOut: signOut, forget: forget)
                        .id(credentials)
                } else {
                    PairView(problem: pairing) { await pair($0) } manual: { keep($0) }
                }
            }
            .onOpenURL { url in
                // A notice's or a Live Activity's chat.
                if let chat = OrbKit.chat(fromLink: url) {
                    Notices.shared.opened = chat
                    return
                }
                guard let code = PairCode(link: url.absoluteString) else { return }
                // A link can come from anywhere; it must not move a paired phone to another server unasked.
                if credentials == nil {
                    Task { await pair(code) }
                } else {
                    switching = code
                }
            }
            .confirmationDialog(
                "Pair this phone with \(switchingHost)?",
                isPresented: Binding(get: { switching != nil }, set: { if !$0 { switching = nil } }),
                titleVisibility: .visible
            ) {
                Button("Pair") {
                    if let code = switching { Task { await pair(code) } }
                    switching = nil
                }
                Button("Cancel", role: .cancel) { switching = nil }
            } message: {
                Text("The session on the current server is forgotten on this phone.")
            }
            // A link opened while this phone is already paired fails out of sight of the pairing screen.
            .alert(
                pairing ?? "",
                isPresented: Binding(
                    get: { credentials != nil && pairing != nil },
                    set: { if !$0 { pairing = nil } }
                )
            ) {
                Button("OK", role: .cancel) {}
            }
        }
    }

    /// The server a waiting pair link points to, for the question asking whether to switch.
    var switchingHost: String {
        switching.flatMap { URL(string: $0.url)?.host() } ?? String(localized: "another server")
    }

    static func fromLaunchArguments() -> Credentials? {
        let d = UserDefaults.standard
        guard let url = d.string(forKey: "serverURL"), let key = d.string(forKey: "accessKey"), !key.isEmpty else { return nil }
        return Credentials(url: url, token: key)
    }

    func pair(_ code: PairCode) async {
        do {
            let c = try await Api.pair(code, device: UIDevice.current.name)
            keep(c)
        } catch {
            pairing = String(localized: "Could not pair: \(error.localizedDescription)")
        }
    }

    func keep(_ c: Credentials) {
        do {
            try CredentialStore.save(c)
            // Another server, or a new session on the same one: the notices' key starts anew with it.
            Notices.shared.forget()
            pairing = nil
            credentials = c
        } catch {
            pairing = error.localizedDescription
        }
    }

    func signOut() {
        if let c = credentials, let session = c.session, let endpoint = c.endpoint {
            Task { try? await Api(endpoint: endpoint).signOut(session: session) }
        }
        CredentialStore.delete()
        Notices.shared.forget()
        credentials = nil
    }

    /// The server ended this device's session, or removed its person: the key is worthless now. Only the key that
    /// was refused is forgotten; a phone paired again since keeps its new one.
    func forget(_ refused: Credentials) {
        guard credentials == refused else { return }
        CredentialStore.delete()
        Notices.shared.forget()
        credentials = nil
        pairing = String(localized: "This device's session on the server was closed. Scan a new QR code to connect again.")
    }
}

struct PairView: View {
    let problem: String?
    let pair: (PairCode) async -> Void
    let manual: (Credentials) -> Void
    @State private var scanning = false
    @State private var showManual = false
    @State private var busy = false
    @State private var note: String?

    var body: some View {
        NavigationStack {
            VStack(spacing: 20) {
                Spacer()
                Image(systemName: "qrcode.viewfinder").font(.system(size: 64)).foregroundStyle(.tint)
                Text("Connect to the server").font(.title2.bold())
                Text("On the desktop, scan the QR code in Settings > Phone. The code is valid for two minutes and works once.")
                    .multilineTextAlignment(.center)
                    .foregroundStyle(.secondary)
                if let message = note ?? problem {
                    Text(message).font(.footnote).foregroundStyle(.red).multilineTextAlignment(.center)
                }
                if busy { ProgressView() }
                Spacer()
                if QRScanner.available {
                    Button("Scan the QR code", systemImage: "camera") { scanning = true }
                        .buttonStyle(.borderedProminent)
                        .controlSize(.large)
                }
                Button("Paste the link", systemImage: "doc.on.clipboard") { pasteLink() }
                    .buttonStyle(.bordered)
                Button("Enter the address by hand") { showManual = true }
                    .font(.footnote)
            }
            .padding(24)
            .sheet(isPresented: $scanning) {
                QRScanner { text in
                    scanning = false
                    use(text)
                }
                .ignoresSafeArea()
            }
            .sheet(isPresented: $showManual) {
                ManualView { manual($0) }
            }
        }
    }

    func pasteLink() {
        guard let text = UIPasteboard.general.string else {
            note = String(localized: "There is no link on the clipboard.")
            return
        }
        use(text)
    }

    func use(_ text: String) {
        guard let code = PairCode(link: text) else {
            note = String(localized: "This is not a pairing link.")
            return
        }
        note = nil
        busy = true
        Task {
            await pair(code)
            busy = false
        }
    }
}

/// The address and the owner's access key, typed by hand.
struct ManualView: View {
    let done: (Credentials) -> Void
    @State private var url = "http://"
    @State private var key = ""
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Address", text: $url)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                    SecureField("Access key", text: $key)
                } footer: {
                    Text("The access key is in the access-key file in the server's data folder and belongs to the owner.")
                }
            }
            .navigationTitle("Connect by hand")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Connect") {
                        done(Credentials(url: url.trimmingCharacters(in: .whitespaces), token: key.trimmingCharacters(in: .whitespaces)))
                        dismiss()
                    }
                    .disabled(URL(string: url) == nil || key.isEmpty)
                }
            }
        }
    }
}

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
    @State private var showSettings = false
    @State private var showSkills = false
    @State private var suggestions: [SkillSuggestion] = []

    enum Route: Hashable {
        case bot(String)
        case chat(String)
    }

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if let api, let me {
                    BotList(store: store, me: me)
                        // The chats' destination exists from here on, so a chat tapped before it can open now.
                        .onAppear { openTapped() }
                        .navigationDestination(for: Route.self) { route in
                            switch route {
                            case .bot(let id): BotView(store: store, api: api, me: me, people: people, bot: id) { path.append(.chat($0)) }
                            case .chat(let id):
                                ChatView(store: store, api: api, me: me) { path.append(.chat($0)) }
                                    .onAppear {
                                        open(chat: id)
                                        Notices.shared.visibleChat = id
                                    }
                                    .onDisappear { if Notices.shared.visibleChat == id { Notices.shared.visibleChat = nil } }
                            }
                        }
                } else {
                    ContentUnavailableView {
                        Label("Connecting", systemImage: "network")
                    } description: {
                        Text(store.problem ?? credentials.url)
                    }
                }
            }
            .navigationTitle("Bots")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { showSkills = true } label: {
                        // The count of skills bots proposed, which wait for the person's answer.
                        HStack(spacing: 4) {
                            Image(systemName: "sparkles")
                            if !suggestions.isEmpty { Text(verbatim: "\(suggestions.count)").font(.footnote.bold()) }
                        }
                    }
                    .accessibilityLabel(suggestions.isEmpty ? Text("Skills") : Text("Skills, \(suggestions.count) suggestions waiting"))
                    .disabled(api == nil)
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Settings", systemImage: "gearshape") { showSettings = true }
                }
            }
            .sheet(isPresented: $showSkills) {
                if let api, let me {
                    SkillsView(store: store, api: api, me: me, suggestions: suggestions) { await refreshSuggestions() }
                }
            }
            .sheet(isPresented: $showSettings) {
                SettingsView(credentials: credentials, me: me) {
                    showSettings = false
                    connection?.stop()
                    signOut()
                }
            }
        }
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

struct BotList: View {
    let store: ChatStore
    let me: Person

    var body: some View {
        List {
            if !store.groupChats.isEmpty {
                Section("Group chats") {
                    ForEach(store.groupChats, id: \.id) { chat in
                        NavigationLink(value: MainView.Route.chat(chat.id)) {
                            HStack(spacing: 12) {
                                Image(systemName: "person.3.fill")
                                    .frame(width: 32, height: 32)
                                    .background(.tint.opacity(0.15), in: Circle())
                                VStack(alignment: .leading) {
                                    Text(chat.title)
                                    if let group = chat.group {
                                        Text(group.bots.map(\.name).joined(separator: ", "))
                                            .font(.caption).foregroundStyle(.secondary)
                                    }
                                }
                                Spacer()
                                if chat.runningTurn != nil { ProgressView().controlSize(.small) }
                            }
                        }
                    }
                }
            }
            ForEach(store.groups, id: \.id) { group in
                let bots = mine.filter { $0.group == group.id }
                if !bots.isEmpty {
                    Section(group.name) { rows(bots) }
                }
            }
            let loose = mine.filter { b in b.group == nil || !store.groups.contains { $0.id == b.group } }
            if !loose.isEmpty {
                Section {
                    rows(loose)
                } header: {
                    if !store.groups.isEmpty { Text("Other") }
                }
            }
            let shared = store.bots.filter { !isMine($0) && $0.archived != true }
            if !shared.isEmpty {
                Section("Shared with you") { rows(shared) }
            }
        }
        .overlay {
            if store.bots.isEmpty && store.groupChats.isEmpty {
                ContentUnavailableView("No bots", systemImage: "person.crop.circle.badge.questionmark", description: Text("Create bots on the desktop."))
            }
        }
    }

    var mine: [Bot] { store.bots.filter { isMine($0) && $0.archived != true } }

    func isMine(_ bot: Bot) -> Bool { bot.owner == nil || bot.owner == me.id }

    func rows(_ bots: [Bot]) -> some View {
        ForEach(bots, id: \.id) { bot in
            NavigationLink(value: MainView.Route.bot(bot.id)) {
                HStack(spacing: 12) {
                    Text(bot.avatar ?? String(bot.name.prefix(1)))
                        .frame(width: 32, height: 32)
                        .background(.tint.opacity(0.15), in: Circle())
                    VStack(alignment: .leading) {
                        Text(bot.name)
                        if let model = bot.model { Text(model).font(.caption).foregroundStyle(.secondary) }
                    }
                }
            }
        }
    }
}

/// A bot's chats, and its panel.
struct BotView: View {
    let store: ChatStore
    let api: Api
    let me: Person
    let people: [PersonInfo]
    let bot: String
    let openChat: (String) -> Void
    @State private var showPanel = false
    @State private var error: String?

    var body: some View {
        let info = store.bots.first { $0.id == bot }
        List {
            if let error {
                Text(error).font(.footnote).foregroundStyle(.red)
            }
            ForEach(store.chats(of: bot), id: \.id) { chat in
                Button { openChat(chat.id) } label: {
                    HStack {
                        Text(chat.title)
                        Spacer()
                        if chat.routine != nil { Image(systemName: "clock").foregroundStyle(.secondary) }
                        if chat.runningTurn != nil { ProgressView().controlSize(.small) }
                    }
                }
                .tint(.primary)
            }
        }
        .navigationTitle(info?.name ?? String(localized: "Bot"))
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Info", systemImage: "info.circle") { showPanel = true }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button("New chat", systemImage: "square.and.pencil") { newChat() }
                    .disabled(info == nil || info?.archived == true)
            }
        }
        .sheet(isPresented: $showPanel) {
            if let info { BotPanel(bot: info, api: api, me: me, people: people, routines: store.routines.filter { $0.bot == bot }) }
        }
    }

    func newChat() {
        Task {
            do {
                let chat = try await api.newChat(bot: bot)
                error = nil
                openChat(chat.id)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

/// What the bot is, who it is shared with, and what it remembers about the person's work with it.
struct BotPanel: View {
    let bot: Bot
    let api: Api
    let me: Person
    let people: [PersonInfo]
    let routines: [Routine]
    @State private var notes: [Note] = []
    @State private var problem: String?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    LabeledContent("Engine", value: bot.engine ?? "claude")
                    LabeledContent("Model", value: bot.model ?? String(localized: "Default"))
                    if let owner = bot.owner, owner != me.id {
                        LabeledContent("Owner", value: name(owner))
                    }
                    if bot.manager == true { Label("Manager bot: reads the chats of its other bots", systemImage: "person.2") }
                }
                if let instructions = bot.instructions, !instructions.isEmpty {
                    Section("Instructions") { Text(instructions).font(.callout) }
                }
                if let shares = bot.shares, !shares.isEmpty {
                    Section("Shared with") {
                        ForEach(Array(shares.enumerated()), id: \.offset) { _, share in
                            LabeledContent(share.person.map(name) ?? String(localized: "Everyone"),
                                           value: share.level == .edit ? String(localized: "Can chat and edit") : String(localized: "Can chat"))
                        }
                    }
                }
                if !routines.isEmpty {
                    Section("Routines") {
                        ForEach(routines, id: \.id) { r in
                            VStack(alignment: .leading) {
                                Text(r.name)
                                Text(r.enabled ? String(localized: "On") : String(localized: "Off")).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                Section {
                    if notes.isEmpty {
                        Text(problem ?? String(localized: "No notes about your work with this bot.")).foregroundStyle(.secondary)
                    }
                    ForEach(notes, id: \.id) { note in
                        Label(note.text, systemImage: note.essential ? "pin" : "note.text")
                    }
                } header: {
                    Text("Memory")
                } footer: {
                    Text("Notes are yours alone; people the bot is shared with cannot see them.")
                }
            }
            .navigationTitle(bot.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
            .task {
                do {
                    notes = try await api.notes(bot: bot.id).notes
                } catch {
                    problem = error.localizedDescription
                }
            }
        }
    }

    func name(_ person: String) -> String {
        people.first { $0.id == person }?.name ?? String(localized: "Someone")
    }
}

struct SettingsView: View {
    let credentials: Credentials
    let me: Person?
    let signOut: () -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section("Server") {
                    LabeledContent("Address", value: credentials.url)
                    if let me { LabeledContent("Person", value: me.name) }
                }
                if Notices.shared.refused {
                    Section {
                        Button("Open the phone's settings") {
                            if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                        }
                    } header: {
                        Text("Notifications")
                    } footer: {
                        Text("Notifications are not allowed. Allow them to hear when bots answer or are waiting for you.")
                    }
                }
                Section {
                    Button("Sign out this device", role: .destructive) { signOut() }
                } footer: {
                    Text("To connect again, show a new QR code on the desktop.")
                }
            }
            .navigationTitle("Settings")
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
    }
}

/// A file chosen for the next message, read into memory until it is sent.
struct Picked: Identifiable {
    let id = UUID()
    let name: String
    let mime: String
    let data: Data
}

struct ChatView: View {
    let store: ChatStore
    let api: Api
    let me: Person
    /// Opens another chat, such as a thread, on top of this one; back returns here.
    let openChat: (String) -> Void
    @State private var draft = ""
    @State private var error: String?
    @State private var files: [Picked] = []
    @State private var importing = false
    @State private var choosingPhotos = false
    @State private var photos: [PhotosPickerItem] = []
    /// The turns opened to show their tool calls and thinking, kept while this chat is open.
    @State private var opened: Set<String> = []
    /// A person's choice to always see everything, kept on this phone.
    @AppStorage("showWholeTurns") private var showAll = false

    /// The largest file the server takes.
    static let maxFile = 25 << 20

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 16) {
                        ForEach(store.messages + store.pending, id: \.id) { m in
                            MessageRow(message: m, me: me.id, group: store.openGroup != nil, store: store, api: api, opened: $opened, showAll: showAll)
                            if store.resumableTurn != nil, m.id == store.messages.last?.id {
                                Button("Continue") { run { try await api.continueTurn(chat: m.chat) } }
                                    .buttonStyle(.bordered)
                                    .buttonBorderShape(.roundedRectangle)
                            }
                        }
                        if let live = store.live {
                            PartsView(turn: live.turn, parts: live.parts, writing: true, store: store, api: api, opened: $opened, showAll: showAll)
                        }
                        if let error {
                            Text(error).font(.footnote).foregroundStyle(.red)
                        }
                        if !store.connected, let problem = store.problem {
                            Text("Connection lost: \(problem)").font(.footnote).foregroundStyle(.secondary)
                        }
                        Color.clear.frame(height: 1).id("end")
                    }
                    .padding(16)
                }
                .scrollDismissesKeyboard(.interactively)
                .onChange(of: store.messages.count + store.pending.count) { proxy.scrollTo("end", anchor: .bottom) }
                .onChange(of: store.live) { proxy.scrollTo("end", anchor: .bottom) }
            }
            threadLines
            Divider()
            composer
        }
        .navigationTitle(store.chats.first { $0.id == store.chat }?.title ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                let title: LocalizedStringKey = showAll ? "Answers only" : "Show everything"
                Button(title, systemImage: showAll ? "text.bubble" : "list.bullet.rectangle") {
                    showAll.toggle()
                }
            }
        }
    }

    /// How a thread stands, in words: a failed or stopped one is not shown as done.
    func threadState(_ t: Chat) -> String {
        if t.runningTurn != nil { return String(localized: "running") }
        switch t.threadStatus {
        case .failed: return String(localized: "failed")
        case .stopped: return String(localized: "stopped")
        default: return String(localized: "done")
        }
    }

    /// A line for each thread the bot opened from this chat: how it stands, a tap opens it, a running one can be stopped.
    @ViewBuilder var threadLines: some View {
        if let chat = store.chat {
            let threads = Array(store.threads(of: chat).prefix(4))
            if !threads.isEmpty {
                VStack(spacing: 6) {
                    ForEach(threads, id: \.id) { t in
                        HStack {
                            Button { openChat(t.id) } label: {
                                Label("Thread: \(t.title) — \(threadState(t))", systemImage: "arrow.triangle.branch")
                                    .font(.footnote)
                                    .lineLimit(1)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                            .tint(.primary)
                            if t.runningTurn != nil {
                                Button("Stop", systemImage: "stop.fill") { run { try await api.stop(chat: t.id) } }
                                    .labelStyle(.iconOnly)
                                    .buttonStyle(.bordered)
                                    .buttonBorderShape(.roundedRectangle)
                            }
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 10))
                    }
                }
                .padding(.horizontal, 12)
                .padding(.top, 6)
            }
        }
    }

    /// A card asking one secret question takes the message field's place: what is written goes to the card only.
    var secretQuestion: (card: String, question: String)? {
        guard let card = store.waitingCard, case .question(let q) = card.spec, q.questions.count == 1,
              q.questions[0].secret == true else { return nil }
        return (card.id, q.questions[0].id)
    }

    /// The word being written, when it starts with `@`: its text after the sign.
    var mentionQuery: String? {
        guard store.openGroup != nil, secretQuestion == nil, let word = draft.split(separator: " ", omittingEmptySubsequences: false).last,
              word.hasPrefix("@"), !draft.hasSuffix("\n") else { return nil }
        return String(word.dropFirst())
    }

    /// The group's bots the word being written could mean.
    var mentions: [GroupBot] {
        guard let query = mentionQuery, let group = store.openGroup else { return [] }
        return group.bots.filter { query.isEmpty || $0.name.lowercased().hasPrefix(query.lowercased()) }
    }

    func mention(_ bot: GroupBot) {
        guard mentionQuery != nil, let at = draft.lastIndex(of: "@") else { return }
        draft = String(draft[..<at]) + "@\(bot.name) "
    }

    var composer: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !files.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(files) { f in
                            HStack(spacing: 4) {
                                Image(systemName: f.mime.hasPrefix("image/") ? "photo" : "doc")
                                Text(f.name).lineLimit(1)
                                Button("Remove", systemImage: "xmark.circle.fill") { files.removeAll { $0.id == f.id } }
                                    .labelStyle(.iconOnly)
                                    .foregroundStyle(.secondary)
                            }
                            .font(.footnote)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 5)
                            .background(.quaternary, in: RoundedRectangle(cornerRadius: 8))
                        }
                    }
                }
            }
            if !mentions.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(mentions, id: \.id) { bot in
                            Button { mention(bot) } label: {
                                Text("@\(bot.name)").font(.footnote)
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 5)
                                    .background(.quaternary, in: RoundedRectangle(cornerRadius: 8))
                            }
                            .tint(.primary)
                        }
                    }
                }
            }
            field
        }
        .padding(12)
        .fileImporter(isPresented: $importing, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            switch result {
            case .success(let urls): urls.forEach(attach)
            case .failure(let e): error = String(localized: "Could not choose the file: \(e.localizedDescription)")
            }
        }
        .photosPicker(isPresented: $choosingPhotos, selection: $photos, matching: .images)
        // The field starts empty either way: a draft is not sent as the secret, and an unsent secret does not show.
        .onChange(of: secretQuestion?.card) { draft = "" }
        .onChange(of: photos) {
            let chosen = photos
            photos = []
            for item in chosen { Task { await attach(item) } }
        }
    }

    var field: some View {
        HStack(alignment: .bottom, spacing: 8) {
            // The server takes no files in a group chat, where a bot's tools are not the owner's.
            if store.openGroup == nil {
            Menu {
                Button("File", systemImage: "doc") { importing = true }
                // A picker inside a menu does not open; the menu's button opens it from the composer.
                Button("Photo", systemImage: "photo") { choosingPhotos = true }
            } label: {
                Image(systemName: "paperclip").padding(10)
            }
            .disabled(secretQuestion != nil)
            }
            Group {
                if secretQuestion != nil {
                    SecureField("Secret answer", text: $draft)
                } else {
                    let prompt: LocalizedStringKey = store.openGroup == nil ? "Message" : "Message · choose a bot with @"
                    TextField(prompt, text: $draft, axis: .vertical)
                        .lineLimit(1...6)
                }
            }
                .padding(10)
                .background(.quaternary, in: RoundedRectangle(cornerRadius: 10))
            if store.live != nil {
                Button("Stop", systemImage: "stop.fill") {
                    if let chat = store.chat { run { try await api.stop(chat: chat) } }
                }
                .labelStyle(.iconOnly)
                .buttonStyle(.bordered)
                .buttonBorderShape(.roundedRectangle)
            }
            Button("Send", systemImage: "arrow.up") { send() }
                .labelStyle(.iconOnly)
                .buttonStyle(.borderedProminent)
                .buttonBorderShape(.roundedRectangle)
                .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && (files.isEmpty || secretQuestion != nil))
        }
    }

    /// Reads a file the person chose; one over the server's limit is named instead.
    func attach(_ url: URL) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        guard size <= Self.maxFile else {
            error = String(localized: "\(url.lastPathComponent) is larger than 25 MB.")
            return
        }
        do {
            let data = try Data(contentsOf: url)
            let mime = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
            files.append(Picked(name: url.lastPathComponent, mime: mime, data: data))
        } catch {
            self.error = String(localized: "\(url.lastPathComponent) could not be read: \(error.localizedDescription)")
        }
    }

    func attach(_ item: PhotosPickerItem) async {
        let type = item.supportedContentTypes.first { $0.preferredMIMEType != nil } ?? .jpeg
        guard let data = try? await item.loadTransferable(type: Data.self) else {
            error = String(localized: "The photo could not be read.")
            return
        }
        guard data.count <= Self.maxFile else {
            error = String(localized: "The photo is larger than 25 MB.")
            return
        }
        let name = "foto-\(files.count + 1).\(type.preferredFilenameExtension ?? "jpg")"
        files.append(Picked(name: name, mime: type.preferredMIMEType ?? "image/jpeg", data: data))
    }

    func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let chat = store.chat else { return }
        // A secret goes to its card only; files wait for the next message.
        if let secret = secretQuestion {
            guard !text.isEmpty else { return }
            draft = ""
            run { _ = try await api.answerCard(secret.card, values: [CardValue(id: secret.question, values: [text])]) }
            return
        }
        guard !text.isEmpty || !files.isEmpty else { return }
        let sending = files
        draft = ""
        files = []
        var parts: [Part] = text.isEmpty ? [] : [.text(PartText(text: text))]
        parts += sending.map { .file(PartFile(id: "", name: $0.name, mime: $0.mime, size: UInt64($0.data.count))) }
        let nonce = UUID().uuidString
        store.addPending(ChatMessage(id: "pending-\(nonce)", chat: chat, author: .person(AuthorPerson(id: me.id, name: me.name)),
                                     parts: parts, createdAt: Int64(Date().timeIntervalSince1970 * 1000),
                                     turn: nil, clientNonce: nonce, status: .done))
        Task {
            do {
                // Each file goes up first; the message then names them.
                var ids: [String] = []
                for f in sending {
                    ids.append(try await api.upload(name: f.name, mime: f.mime, data: f.data).id)
                }
                _ = try await api.send(chat: chat, nonce: nonce, text: text, files: ids)
                error = nil
                let open = store.chats.first { $0.id == chat }
                let bot = open.flatMap { c in store.bots.first { $0.id == c.bot } }
                // A group has no single bot to name; its title says whose turn it is.
                TurnActivity.start(chat: chat, bot: open?.group != nil ? open?.title ?? String(localized: "Group") : bot?.name ?? String(localized: "Bot"), api: api)
            } catch {
                store.dropPending(nonce: nonce)
                self.error = String(localized: "Could not send the message: \(error.localizedDescription)")
            }
        }
    }

    func run(_ work: @escaping @Sendable () async throws -> Void) {
        Task {
            do {
                try await work()
                error = nil
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

struct MessageRow: View {
    let message: ChatMessage
    let me: String
    /// In a group chat every message names who wrote it.
    let group: Bool
    let store: ChatStore
    let api: Api
    @Binding var opened: Set<String>
    let showAll: Bool

    var body: some View {
        switch message.author {
        case .person(let who) where who.id != me && group:
            // Another person of the group: on the left, with their name.
            VStack(alignment: .leading, spacing: 2) {
                Text(who.name).font(.caption.bold()).foregroundStyle(.secondary)
                Text(plain(message.parts))
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
            }
        case .person:
            HStack {
                Spacer(minLength: 48)
                Text(plain(message.parts))
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(.tint.opacity(0.15), in: RoundedRectangle(cornerRadius: 12))
                    .opacity(message.id.hasPrefix("pending-") ? 0.6 : 1)
            }
        case .system:
            // The server's own line, such as why the bots stopped handing work to each other.
            Text(plain(message.parts)).font(.footnote).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .center)
        default:
            VStack(alignment: .leading, spacing: 6) {
                if group, case .bot(let who) = message.author {
                    Text(who.name).font(.caption.bold()).foregroundStyle(.secondary)
                }
                PartsView(turn: message.turn ?? message.id, parts: message.parts, writing: false, store: store, api: api, opened: $opened, showAll: showAll)
                switch message.status {
                case .interrupted: note(String(localized: "The reply was interrupted: the server restarted."))
                case .stopped: note(String(localized: "Stopped."))
                case .failed: note(message.error ?? String(localized: "The reply failed."))
                default: EmptyView()
                }
            }
        }
    }

    func note(_ text: String) -> some View {
        Text(text).font(.footnote).foregroundStyle(.secondary)
    }
}

struct PartsView: View {
    let turn: String
    let parts: [Part]
    let writing: Bool
    let store: ChatStore
    let api: Api
    @Binding var opened: Set<String>
    let showAll: Bool

    var open: Bool { showAll || opened.contains(turn) }

    var body: some View {
        let keep = Focus.kept(parts, running: writing)
        VStack(alignment: .leading, spacing: 6) {
            if !showAll, Focus.hides(parts, running: writing) {
                let title: LocalizedStringKey = open ? "Answer only" : "Whole conversation"
                Button(title, systemImage: open ? "chevron.up" : "chevron.down") {
                    if open { opened.remove(turn) } else { opened.insert(turn) }
                }
                .font(.footnote)
                .buttonStyle(.bordered)
                .buttonBorderShape(.roundedRectangle)
            }
            ForEach(Array(parts.enumerated()), id: \.offset) { i, part in
                switch part {
                case .text(let t):
                    if open || keep[i] { Text(LocalizedStringKey(t.text)) }
                case .tool(let t):
                    if open {
                        Label(t.title.flatMap { $0.isEmpty ? nil : $0 } ?? t.name, systemImage: icon(t.status))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                case .thought(let t):
                    if open, !t.text.isEmpty {
                        Text(t.text).font(.footnote).foregroundStyle(.secondary)
                    }
                case .file(let f):
                    Label {
                        Text(verbatim: "\(f.name) (\(ByteCountFormatter.string(fromByteCount: Int64(f.size), countStyle: .file)))")
                    } icon: {
                        Image(systemName: "paperclip")
                    }
                    .font(.footnote)
                case .card(let c):
                    if let card = store.cards[c.id] {
                        CardView(card: card, api: api)
                    }
                case .unknown:
                    EmptyView()
                }
            }
            if writing {
                // The step is all a folded running turn shows of its work.
                HStack(spacing: 6) {
                    ProgressView().controlSize(.small)
                    if !open, let step = Focus.step(parts) {
                        Text("Working: \(step)").font(.footnote).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    func icon(_ status: ToolStatus) -> String {
        switch status {
        case .running: "terminal"
        case .completed: "checkmark"
        case .failed: "xmark"
        case .unknown: "questionmark"
        }
    }
}

/// A bot's card: questions or a form to answer here, or a status. Once closed it stays, read-only.
struct CardView: View {
    let card: Card
    let api: Api
    @State private var chosen: [String: Set<String>] = [:]
    @State private var written: [String: String] = [:]
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            switch card.spec {
            case .question(let q):
                ForEach(q.questions, id: \.id) { question($0, alone: q.questions.count == 1) }
            case .form(let f):
                Text(f.title).font(.headline)
                ForEach(f.fields, id: \.id) { field($0) }
            case .status(let s):
                Label(s.title, systemImage: s.progress == .done ? "checkmark.circle" : s.progress == .failed ? "xmark.circle" : "hourglass")
                    .font(.subheadline.weight(.semibold))
                if let text = s.text { Text(text).font(.footnote).foregroundStyle(.secondary) }
            case .page(let p):
                // The page opens in the browser; its link opens that page and its data only.
                if let url = URL(string: p.link, relativeTo: api.endpoint.base) {
                    Link(destination: url) { Label(p.title, systemImage: "macwindow") }
                        .font(.subheadline.weight(.semibold))
                } else {
                    Label(p.title, systemImage: "macwindow").font(.subheadline.weight(.semibold))
                }
            case .unknown:
                Text("A card this app cannot show.").font(.footnote).foregroundStyle(.secondary)
            }
            if let text = card.answer?.text {
                Text("Answered in the chat: \(text)").font(.footnote).foregroundStyle(.secondary)
            }
            footer
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 12))
    }

    var waiting: Bool { card.state == .pending }

    @ViewBuilder func question(_ q: CardQuestion, alone: Bool) -> some View {
        Text(q.question).font(.subheadline.weight(.semibold))
        if let d = q.detail { Text(d).font(.footnote).foregroundStyle(.secondary) }
        let options = q.options ?? []
        let given = card.answer?.values?.first { $0.id == q.id }?.values ?? []
        if !options.isEmpty {
            ForEach(options, id: \.id) { o in
                let on = waiting ? chosen[q.id, default: []].contains(o.id) : given.contains(o.id)
                // An approval's refusal reads as one (its options are allow, deny and always).
                Button(role: q.id == "approval" && o.id == "deny" ? .destructive : nil) {
                    if alone && q.multiple != true {
                        answer([CardValue(id: q.id, values: [o.id])])
                    } else if q.multiple == true {
                        chosen[q.id, default: []].formSymmetricDifference([o.id])
                    } else {
                        chosen[q.id] = [o.id]
                    }
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Label(o.label, systemImage: on ? "checkmark.circle.fill" : "circle")
                        if let d = o.description { Text(d).font(.caption).foregroundStyle(.secondary) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.bordered)
                .buttonBorderShape(.roundedRectangle)
                .disabled(!waiting || busy)
            }
        } else if q.secret == true {
            if waiting {
                Text("Secret question: write the answer in the field below; it is not saved as a message.").font(.footnote).foregroundStyle(.secondary)
            } else if card.state == .answered {
                Text(verbatim: "••••").foregroundStyle(.secondary)
            }
        } else if waiting {
            TextField("Answer", text: binding(q.id), axis: .vertical)
                .textFieldStyle(.roundedBorder)
        } else if let text = given.first {
            Text(text).foregroundStyle(.secondary)
        }
    }

    @ViewBuilder func field(_ f: FormField) -> some View {
        let label = f.label + (f.required == true ? " *" : "")
        let given = card.answer?.values?.first { $0.id == f.id }?.values.first
        if !waiting {
            LabeledContent(label, value: given ?? "—")
        } else if f.kind == .select {
            Picker(label, selection: binding(f.id)) {
                Text("Choose").tag("")
                ForEach(f.options ?? [], id: \.self) { Text($0).tag($0) }
            }
        } else {
            VStack(alignment: .leading, spacing: 4) {
                Text(label).font(.footnote)
                TextField(f.kind == .date ? "2026-12-31" : (f.placeholder ?? ""), text: binding(f.id), axis: f.kind == .textarea ? .vertical : .horizontal)
                    .textFieldStyle(.roundedBorder)
                    .lineLimit(f.kind == .textarea ? 3...8 : 1...1)
            }
        }
    }

    @ViewBuilder var footer: some View {
        switch card.state {
        case .pending:
            let single: Bool = {
                if case .question(let q) = card.spec, q.questions.count == 1, q.questions[0].multiple != true,
                   !(q.questions[0].options ?? []).isEmpty || q.questions[0].secret == true { return true }
                return false
            }()
            HStack {
                if !single {
                    Button(submitLabel) { answer(values()) }
                        .buttonStyle(.borderedProminent)
                        .buttonBorderShape(.roundedRectangle)
                }
                Button("Skip") { run { _ = try await api.skipCard(card.id) } }
                    .buttonStyle(.bordered)
                    .buttonBorderShape(.roundedRectangle)
            }
            .disabled(busy)
            if let error { Text(error).font(.footnote).foregroundStyle(.red) }
        case .skipped:
            Text("Skipped.").font(.footnote).foregroundStyle(.secondary)
        case .expired:
            Text("Closed before an answer came.").font(.footnote).foregroundStyle(.secondary)
        default:
            EmptyView()
        }
    }

    var submitLabel: String {
        if case .form(let f) = card.spec, let s = f.submit { return s }
        return String(localized: "Send")
    }

    func binding(_ id: String) -> Binding<String> {
        Binding(get: { written[id] ?? initial(id) }, set: { written[id] = $0 })
    }

    func initial(_ id: String) -> String {
        if case .form(let f) = card.spec { return f.fields.first { $0.id == id }?.value ?? "" }
        return ""
    }

    func values() -> [CardValue] {
        switch card.spec {
        case .question(let q):
            return q.questions.map { q in
                (q.options ?? []).isEmpty
                    ? CardValue(id: q.id, values: [written[q.id] ?? ""])
                    : CardValue(id: q.id, values: (q.options ?? []).map(\.id).filter { chosen[q.id, default: []].contains($0) })
            }
        case .form(let f):
            return f.fields.map { CardValue(id: $0.id, values: [written[$0.id] ?? $0.value ?? ""]) }
        default:
            return []
        }
    }

    func answer(_ values: [CardValue]) {
        run { _ = try await api.answerCard(card.id, values: values) }
    }

    func run(_ work: @escaping @Sendable () async throws -> Void) {
        busy = true
        Task {
            do {
                try await work()
                error = nil
            } catch {
                self.error = error.localizedDescription
            }
            busy = false
        }
    }
}

func plain(_ parts: [Part]) -> String {
    parts.compactMap {
        switch $0 {
        case .text(let t): t.text
        case .file(let f): "📎 \(f.name)"
        default: nil
        }
    }.joined(separator: "\n")
}

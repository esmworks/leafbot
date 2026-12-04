import OrbKit
import SwiftUI
import UIKit

/// The device's key to its server lives in the Keychain. It comes from pairing: the QR code the desktop shows, or
/// the same link opened or pasted (`openrustbot://pair?...`). Typing the address and the owner's access key is the
/// fallback. Launch arguments `-serverURL` and `-accessKey` set them too, for the simulator.
@main
struct OrbApp: App {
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
                guard let code = PairCode(link: url.absoluteString) else { return }
                // A link can come from anywhere; it must not move a paired phone to another server unasked.
                if credentials == nil {
                    Task { await pair(code) }
                } else {
                    switching = code
                }
            }
            .confirmationDialog(
                "Bu telefon \(switching.flatMap { URL(string: $0.url)?.host() } ?? "başka bir sunucu") ile eşleşsin mi?",
                isPresented: Binding(get: { switching != nil }, set: { if !$0 { switching = nil } }),
                titleVisibility: .visible
            ) {
                Button("Eşleştir") {
                    if let code = switching { Task { await pair(code) } }
                    switching = nil
                }
                Button("Vazgeç", role: .cancel) { switching = nil }
            } message: {
                Text("Şu anki sunucudaki oturum bu telefonda unutulur.")
            }
            // A link opened while this phone is already paired fails out of sight of the pairing screen.
            .alert(
                pairing ?? "",
                isPresented: Binding(
                    get: { credentials != nil && pairing != nil },
                    set: { if !$0 { pairing = nil } }
                )
            ) {
                Button("Tamam", role: .cancel) {}
            }
        }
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
            pairing = "Eşleşilemedi: \(error.localizedDescription)"
        }
    }

    func keep(_ c: Credentials) {
        do {
            try CredentialStore.save(c)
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
        credentials = nil
    }

    /// The server ended this device's session, or removed its person: the key is worthless now. Only the key that
    /// was refused is forgotten; a phone paired again since keeps its new one.
    func forget(_ refused: Credentials) {
        guard credentials == refused else { return }
        CredentialStore.delete()
        credentials = nil
        pairing = "Bu cihazın sunucudaki oturumu kapatıldı. Yeniden bağlanmak için yeni bir QR kodu tarayın."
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
                Text("Sunucuya bağlan").font(.title2.bold())
                Text("Masaüstünde Ayarlar > Telefon'daki QR kodunu tarayın. Kod iki dakika geçerlidir ve bir kez kullanılır.")
                    .multilineTextAlignment(.center)
                    .foregroundStyle(.secondary)
                if let message = note ?? problem {
                    Text(message).font(.footnote).foregroundStyle(.red).multilineTextAlignment(.center)
                }
                if busy { ProgressView() }
                Spacer()
                if QRScanner.available {
                    Button("QR kodunu tara", systemImage: "camera") { scanning = true }
                        .buttonStyle(.borderedProminent)
                        .controlSize(.large)
                }
                Button("Bağlantıyı yapıştır", systemImage: "doc.on.clipboard") { pasteLink() }
                    .buttonStyle(.bordered)
                Button("Adresi elle gir") { showManual = true }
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
            note = "Panoda bağlantı yok."
            return
        }
        use(text)
    }

    func use(_ text: String) {
        guard let code = PairCode(link: text) else {
            note = "Bu bir eşleşme bağlantısı değil."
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
                    TextField("Adres", text: $url)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                    SecureField("Erişim anahtarı", text: $key)
                } footer: {
                    Text("Erişim anahtarı sunucunun veri klasöründeki access-key dosyasındadır ve sahibe aittir.")
                }
            }
            .navigationTitle("Elle bağlan")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Vazgeç") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Bağlan") {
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
    @State private var connection: Connection?
    @State private var api: Api?
    @State private var me: Person?
    @State private var people: [PersonInfo] = []
    @State private var path: [Route] = []
    @State private var showSettings = false

    enum Route: Hashable {
        case bot(String)
        case chat(String)
    }

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if let api, let me {
                    BotList(store: store, me: me)
                        .navigationDestination(for: Route.self) { route in
                            switch route {
                            case .bot(let id): BotView(store: store, api: api, me: me, people: people, bot: id) { path.append(.chat($0)) }
                            case .chat(let id): ChatView(store: store, api: api, me: me).onAppear { open(chat: id) }
                            }
                        }
                } else {
                    ContentUnavailableView {
                        Label("Bağlanıyor", systemImage: "network")
                    } description: {
                        Text(store.problem ?? credentials.url)
                    }
                }
            }
            .navigationTitle("Botlar")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Ayarlar", systemImage: "gearshape") { showSettings = true }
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
        // The socket's task outlives the view; a phone paired again must not keep the old key's connection.
        .onDisappear { connection?.stop() }
    }

    func connect() async {
        guard let endpoint = credentials.endpoint else {
            store.problem = "Adres okunamadı."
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
        let c = Connection(endpoint: endpoint, store: store) { forget(refused) }
        connection = c
        c.start()
    }
}

struct BotList: View {
    let store: ChatStore
    let me: Person

    var body: some View {
        List {
            ForEach(store.groups, id: \.id) { group in
                let bots = mine.filter { $0.group == group.id }
                if !bots.isEmpty {
                    Section(group.name) { rows(bots) }
                }
            }
            let loose = mine.filter { b in b.group == nil || !store.groups.contains { $0.id == b.group } }
            if !loose.isEmpty {
                Section(store.groups.isEmpty ? "" : "Diğer") { rows(loose) }
            }
            let shared = store.bots.filter { !isMine($0) && $0.archived != true }
            if !shared.isEmpty {
                Section("Seninle paylaşılan") { rows(shared) }
            }
        }
        .overlay {
            if store.bots.isEmpty {
                ContentUnavailableView("Bot yok", systemImage: "person.crop.circle.badge.questionmark", description: Text("Botları masaüstünde oluşturun."))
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
        .navigationTitle(info?.name ?? "Bot")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Bilgi", systemImage: "info.circle") { showPanel = true }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button("Yeni sohbet", systemImage: "square.and.pencil") { newChat() }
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
                    LabeledContent("Motor", value: bot.engine ?? "claude")
                    LabeledContent("Model", value: bot.model ?? "Varsayılan")
                    if let owner = bot.owner, owner != me.id {
                        LabeledContent("Sahibi", value: name(owner))
                    }
                    if bot.manager == true { Label("Yönetici bot: diğer botlarının sohbetlerini okur", systemImage: "person.2") }
                }
                if let instructions = bot.instructions, !instructions.isEmpty {
                    Section("Talimat") { Text(instructions).font(.callout) }
                }
                if let shares = bot.shares, !shares.isEmpty {
                    Section("Paylaşıldığı kişiler") {
                        ForEach(Array(shares.enumerated()), id: \.offset) { _, share in
                            LabeledContent(share.person.map(name) ?? "Herkes", value: share.level == .edit ? "Konuşur ve değiştirir" : "Konuşur")
                        }
                    }
                }
                if !routines.isEmpty {
                    Section("Rutinler") {
                        ForEach(routines, id: \.id) { r in
                            VStack(alignment: .leading) {
                                Text(r.name)
                                Text(r.enabled ? "Açık" : "Kapalı").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                Section {
                    if notes.isEmpty {
                        Text(problem ?? "Bu botla işine dair not yok.").foregroundStyle(.secondary)
                    }
                    ForEach(notes, id: \.id) { note in
                        Label(note.text, systemImage: note.essential ? "pin" : "note.text")
                    }
                } header: {
                    Text("Hafıza")
                } footer: {
                    Text("Notlar yalnızca senin; bot başkasıyla paylaşılsa da onlar göremez.")
                }
            }
            .navigationTitle(bot.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Bitti") { dismiss() } }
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
        people.first { $0.id == person }?.name ?? "Biri"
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
                Section("Sunucu") {
                    LabeledContent("Adres", value: credentials.url)
                    if let me { LabeledContent("Kişi", value: me.name) }
                }
                Section {
                    Button("Bu cihazın oturumunu kapat", role: .destructive) { signOut() }
                } footer: {
                    Text("Yeniden bağlanmak için masaüstünde yeni bir QR kodu gösterin.")
                }
            }
            .navigationTitle("Ayarlar")
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Bitti") { dismiss() } }
            }
        }
    }
}

struct ChatView: View {
    let store: ChatStore
    let api: Api
    let me: Person
    @State private var draft = ""
    @State private var error: String?

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 16) {
                        ForEach(store.messages + store.pending, id: \.id) { m in
                            MessageRow(message: m)
                            if store.resumableTurn != nil, m.id == store.messages.last?.id {
                                Button("Devam ettir") { run { try await api.continueTurn(chat: m.chat) } }
                                    .buttonStyle(.bordered)
                                    .buttonBorderShape(.roundedRectangle)
                            }
                        }
                        if let live = store.live {
                            PartsView(parts: live.parts, writing: true)
                        }
                        if let error {
                            Text(error).font(.footnote).foregroundStyle(.red)
                        }
                        if !store.connected, let problem = store.problem {
                            Text("Bağlantı koptu: \(problem)").font(.footnote).foregroundStyle(.secondary)
                        }
                        Color.clear.frame(height: 1).id("end")
                    }
                    .padding(16)
                }
                .scrollDismissesKeyboard(.interactively)
                .onChange(of: store.messages.count + store.pending.count) { proxy.scrollTo("end", anchor: .bottom) }
                .onChange(of: store.live) { proxy.scrollTo("end", anchor: .bottom) }
            }
            Divider()
            composer
        }
        .navigationTitle(store.chats.first { $0.id == store.chat }?.title ?? "")
        .navigationBarTitleDisplayMode(.inline)
    }

    var composer: some View {
        HStack(alignment: .bottom, spacing: 8) {
            TextField("Mesaj", text: $draft, axis: .vertical)
                .lineLimit(1...6)
                .padding(10)
                .background(.quaternary, in: RoundedRectangle(cornerRadius: 10))
            if store.live != nil {
                Button("Durdur", systemImage: "stop.fill") {
                    if let chat = store.chat { run { try await api.stop(chat: chat) } }
                }
                .labelStyle(.iconOnly)
                .buttonStyle(.bordered)
                .buttonBorderShape(.roundedRectangle)
            }
            Button("Gönder", systemImage: "arrow.up") { send() }
                .labelStyle(.iconOnly)
                .buttonStyle(.borderedProminent)
                .buttonBorderShape(.roundedRectangle)
                .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .padding(12)
    }

    func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, let chat = store.chat else { return }
        draft = ""
        let nonce = UUID().uuidString
        store.addPending(ChatMessage(id: "pending-\(nonce)", chat: chat, author: .person(AuthorPerson(id: me.id, name: me.name)),
                                     parts: [.text(PartText(text: text))], createdAt: Int64(Date().timeIntervalSince1970 * 1000),
                                     turn: nil, clientNonce: nonce, status: .done))
        Task {
            do {
                _ = try await api.send(chat: chat, nonce: nonce, text: text)
                error = nil
            } catch {
                store.dropPending(nonce: nonce)
                self.error = "Mesaj gönderilemedi: \(error.localizedDescription)"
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

    var body: some View {
        switch message.author {
        case .person:
            HStack {
                Spacer(minLength: 48)
                Text(plain(message.parts))
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(.tint.opacity(0.15), in: RoundedRectangle(cornerRadius: 12))
                    .opacity(message.id.hasPrefix("pending-") ? 0.6 : 1)
            }
        default:
            VStack(alignment: .leading, spacing: 6) {
                PartsView(parts: message.parts, writing: false)
                switch message.status {
                case .interrupted: note("Tur kesildi: sunucu yeniden başladı.")
                case .stopped: note("Durduruldu.")
                case .failed: note(message.error ?? "Tur başarısız oldu.")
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
    let parts: [Part]
    let writing: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(parts.enumerated()), id: \.offset) { _, part in
                switch part {
                case .text(let t):
                    Text(LocalizedStringKey(t.text))
                case .tool(let t):
                    Label(t.name, systemImage: icon(t.status))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                case .file(let f):
                    Label("\(f.name) (\(ByteCountFormatter.string(fromByteCount: Int64(f.size), countStyle: .file)))", systemImage: "paperclip")
                        .font(.footnote)
                case .unknown:
                    EmptyView()
                }
            }
            if writing {
                ProgressView().controlSize(.small)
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

func plain(_ parts: [Part]) -> String {
    parts.compactMap { if case .text(let t) = $0 { t.text } else { nil } }.joined(separator: "\n")
}

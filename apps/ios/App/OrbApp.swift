import OrbKit
import SwiftUI

/// The server address and key come from the settings sheet (kept in `UserDefaults` for now; the Keychain and
/// pairing come later). Launch arguments `-serverURL` and `-accessKey` set them too, for the simulator.
@main
struct OrbApp: App {
    @AppStorage("serverURL") private var serverURL = "http://127.0.0.1:7420"
    @AppStorage("accessKey") private var accessKey = ""

    var body: some Scene {
        WindowGroup {
            RootView(serverURL: $serverURL, accessKey: $accessKey)
        }
    }
}

struct RootView: View {
    @Binding var serverURL: String
    @Binding var accessKey: String
    @State private var store = ChatStore()
    @State private var connection: Connection?
    @State private var api: Api?
    @State private var me: Person?
    @State private var title = "Claude"
    @State private var showSettings = false

    var endpoint: Endpoint? {
        guard let url = URL(string: serverURL), !accessKey.isEmpty else { return nil }
        return Endpoint(base: url, key: accessKey)
    }

    var body: some View {
        NavigationStack {
            Group {
                if let api, let me {
                    ChatView(store: store, api: api, me: me)
                } else {
                    ContentUnavailableView {
                        Label(endpoint == nil ? "Sunucu ayarlanmadı" : "Bağlanıyor", systemImage: "network")
                    } description: {
                        Text(store.problem ?? (endpoint == nil ? "Sunucunun adresini ve erişim anahtarını girin." : serverURL))
                    }
                }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Ayarlar", systemImage: "gearshape") { showSettings = true }
                }
            }
            .sheet(isPresented: $showSettings) {
                SettingsView(serverURL: $serverURL, accessKey: $accessKey)
            }
        }
        .task(id: endpoint) { await connect() }
    }

    func connect() async {
        connection?.stop()
        connection = nil
        api = nil
        guard let endpoint else { return }
        let api = Api(endpoint: endpoint)
        while !Task.isCancelled {
            do {
                let state = try await api.state()
                guard let chat = state.chats.first else {
                    store.problem = "Sunucuda sohbet yok."
                    return
                }
                store.setCatalog(bots: state.bots, groups: state.groups ?? [], chats: state.chats, routines: state.routines ?? [])
                store.select(chat: chat.id)
                title = chat.title
                me = state.me
                self.api = api
                let c = Connection(endpoint: endpoint, store: store)
                connection = c
                c.start()
                return
            } catch {
                store.problem = error.localizedDescription
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }
}

struct SettingsView: View {
    @Binding var serverURL: String
    @Binding var accessKey: String
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section("Sunucu") {
                    TextField("Adres", text: $serverURL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                    SecureField("Erişim anahtarı", text: $accessKey)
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

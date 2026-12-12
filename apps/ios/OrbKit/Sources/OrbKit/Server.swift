import Foundation

/// Where the server is and the key to reach it. The key goes in `Authorization: Bearer`, never in a URL.
public struct Endpoint: Sendable, Equatable {
    public var base: URL
    public var key: String

    public init(base: URL, key: String) {
        self.base = base
        self.key = key
    }
}

public struct ServerError: Error, LocalizedError, Sendable {
    public var message: String
    /// The HTTP status, or 0 when the request never got an answer.
    public var status: Int = 0
    public var errorDescription: String? { message }

    public init(message: String, status: Int = 0) {
        self.message = message
        self.status = status
    }

    /// The server no longer knows this device's key: its session was ended or the person removed.
    public var unauthorized: Bool { status == 401 }
}

/// Where a server is now. A server with an address keeps the same one; a server reached through the leafbot.app relay
/// is at a port of this phone's loopback that changes, with its session, each time the tunnel is made again, so every
/// request asks first.
public final class ServerRoute: @unchecked Sendable {
    private let lock = NSLock()
    private var last: Endpoint
    private let refresh: (@Sendable () async throws -> Endpoint)?

    public init(_ endpoint: Endpoint) {
        last = endpoint
        refresh = nil
    }

    /// `refresh` answers where the server is now, making the way to it again when it is gone.
    public init(first: Endpoint, refresh: @escaping @Sendable () async throws -> Endpoint) {
        last = first
        self.refresh = refresh
    }

    /// The endpoint last known, for what cannot wait, such as a link drawn in a message.
    public var current: Endpoint {
        lock.withLock { last }
    }

    public func resolve() async throws -> Endpoint {
        guard let refresh else { return current }
        let now = try await refresh()
        lock.withLock { last = now }
        return now
    }
}

/// HTTP commands.
public struct Api: Sendable {
    public let route: ServerRoute
    /// Where the server was last reached.
    public var endpoint: Endpoint { route.current }

    public init(endpoint: Endpoint) {
        route = ServerRoute(endpoint)
    }

    public init(route: ServerRoute) {
        self.route = route
    }

    public func state() async throws -> ServerState {
        try await call("GET", "/api/state", body: Optional<SendMessage>.none)
    }

    /// Sends a person's message; `files` are ids from `upload`, and with files the text may be empty. `replyTo` is the
    /// message it answers, which the chat shows above it.
    public func send(chat: String, nonce: String, text: String, files: [String] = [], replyTo: String? = nil) async throws -> Sent {
        try await call("POST", "/api/chats/\(chat)/messages", body: SendMessage(clientNonce: nonce, text: text, files: files.isEmpty ? nil : files, replyTo: replyTo))
    }

    /// Puts one emoji on a bot's message, or with none takes it off.
    public func react(message: String, emoji: String?) async throws {
        _ = try await raw("PUT", "/api/messages/\(message)/reaction", body: try JSONEncoder().encode(Reaction(emoji: emoji)))
    }

    /// Pins a message over its chat, or with none unpins the one there.
    public func pin(chat: String, message: String?) async throws {
        _ = try await raw("PUT", "/api/chats/\(chat)/pin", body: try JSONEncoder().encode(Pin(message: message)))
    }

    /// Deletes a message; the bot does not read one deleted before it answered.
    public func deleteMessage(_ id: String) async throws {
        _ = try await raw("DELETE", "/api/messages/\(id)", body: nil)
    }

    /// Sends a file for a later message.
    public func upload(name: String, mime: String, data: Data) async throws -> FileInfo {
        let reply = try await raw("POST", "/api/files", body: data, contentType: mime, query: [URLQueryItem(name: "name", value: name)])
        return try JSONDecoder().decode(FileInfo.self, from: reply)
    }

    public func stop(chat: String) async throws {
        _ = try await raw("POST", "/api/chats/\(chat)/stop", body: nil)
    }

    public func continueTurn(chat: String) async throws {
        _ = try await raw("POST", "/api/chats/\(chat)/continue", body: nil)
    }

    /// Answers a card: for each question or field, the chosen option ids or the one text written.
    public func answerCard(_ card: String, values: [CardValue]) async throws -> Card {
        try await call("POST", "/api/cards/\(card)/answer", body: AnswerCard(values: values))
    }

    /// Closes a card without answering it.
    public func skipCard(_ card: String) async throws -> Card {
        try await call("POST", "/api/cards/\(card)/skip", body: Optional<EditChat>.none)
    }

    public func newChat(bot: String) async throws -> Chat {
        try await call("POST", "/api/bots/\(bot)/chats", body: EditChat())
    }

    /// A bot's notes, or with no bot the person's own.
    public func notes(bot: String?) async throws -> Notes {
        try await call("GET", bot.map { "/api/bots/\($0)/notes" } ?? "/api/notes", body: Optional<EditChat>.none)
    }

    public func newNote(bot: String?, _ note: NewNote) async throws -> Note {
        try await call("POST", bot.map { "/api/bots/\($0)/notes" } ?? "/api/notes", body: note)
    }

    public func editNote(_ id: String, _ change: EditNote) async throws -> Note {
        try await call("PATCH", "/api/notes/\(id)", body: change)
    }

    public func forgetNote(_ id: String) async throws {
        _ = try await raw("DELETE", "/api/notes/\(id)", body: nil)
    }

    public func updateBot(_ bot: String, _ change: UpdateBot) async throws -> Bot {
        try await call("PATCH", "/api/bots/\(bot)", body: change)
    }

    /// Replaces everyone the bot is shared with.
    public func setShares(bot: String, _ shares: BotShares) async throws -> Bot {
        try await call("PUT", "/api/bots/\(bot)/shares", body: shares)
    }

    public func newRoutine(bot: String, _ routine: NewRoutine) async throws -> Routine {
        try await call("POST", "/api/bots/\(bot)/routines", body: routine)
    }

    public func editRoutine(_ id: String, _ change: EditRoutine) async throws -> Routine {
        try await call("PATCH", "/api/routines/\(id)", body: change)
    }

    public func deleteRoutine(_ id: String) async throws {
        _ = try await raw("DELETE", "/api/routines/\(id)", body: nil)
    }

    /// Runs a routine now; its answer arrives in the routine's chat.
    public func runRoutine(_ id: String) async throws {
        _ = try await raw("POST", "/api/routines/\(id)/run", body: nil)
    }

    /// The ready-made bots and the catalog's skills, in the app's language.
    public func catalog() async throws -> Catalog {
        try await call("GET", "/api/catalog", body: Optional<EditChat>.none)
    }

    /// The names and descriptions of the skills in a bot's folder.
    public func skills(bot: String) async throws -> [Skill] {
        try await call("GET", "/api/bots/\(bot)/skills", body: Optional<EditChat>.none)
    }

    /// Writes a skill into the bot's folder; `name` is lowercase letters and digits joined by hyphens.
    public func putSkill(bot: String, name: String, description: String, body: String) async throws -> SkillText {
        try await call("PUT", "/api/bots/\(bot)/skills/\(name)", body: PutSkill(description: description, body: body))
    }

    /// The skills bots proposed to the person, which wait for their answer.
    public func skillSuggestions() async throws -> [SkillSuggestion] {
        try await call("GET", "/api/skill-suggestions", body: Optional<EditChat>.none)
    }

    /// Accepts a proposed skill, with the changes the person made to it.
    public func acceptSkillSuggestion(_ id: String, _ edit: AcceptSkillSuggestion = AcceptSkillSuggestion()) async throws -> SkillText {
        try await call("POST", "/api/skill-suggestions/\(id)/accept", body: edit)
    }

    public func dismissSkillSuggestion(_ id: String) async throws {
        _ = try await raw("POST", "/api/skill-suggestions/\(id)/dismiss", body: nil)
    }

    public func providers() async throws -> [Provider] {
        try await call("GET", "/api/providers", body: Optional<EditChat>.none)
    }

    public func setProvider(_ id: String, _ value: SetProvider) async throws -> Provider {
        try await call("PUT", "/api/providers/\(id)", body: value)
    }

    public func deleteProvider(_ id: String) async throws {
        _ = try await raw("DELETE", "/api/providers/\(id)", body: nil)
    }

    public func sessions() async throws -> [ServerSession] {
        let list: ServerSessions = try await call("GET", "/api/sessions", body: Optional<EditChat>.none)
        return list.sessions
    }

    /// Ends this device's own session on the server.
    public func signOut(session: String) async throws {
        _ = try await raw("DELETE", "/api/sessions/\(session)", body: nil)
    }

    /// Trades the code from a QR code for a session of this device's own; needs no key.
    public static func pair(_ code: PairCode, device: String) async throws -> Credentials {
        guard let base = URL(string: code.url) else { throw ServerError(message: "The code's address cannot be read.") }
        let api = Api(endpoint: Endpoint(base: base, key: ""))
        let token: DeviceToken = try await api.call("POST", "/api/sessions/pair", body: PairDevice(code: code.code, device: device))
        return Credentials(url: code.url, token: token.token, session: token.session)
    }

    func call<B: Encodable, T: Decodable>(_ method: String, _ path: String, body: B?) async throws -> T {
        let data = try await raw(method, path, body: try body.map { try JSONEncoder().encode($0) })
        return try JSONDecoder().decode(T.self, from: data)
    }

    /// The language the app shows, as the primary subtag the server's texts are named by (`zh-Hans` is `zh`, `pt-BR`
    /// is `pt`). The server's refusals are shown to the person as they come, so they must be in the language of the
    /// screens around them, not in whatever the phone is set to when the app has no translation for it.
    public static let language = languageCode(Bundle.main.preferredLocalizations.first ?? "en")

    static func languageCode(_ localization: String) -> String {
        let primary = localization.split(whereSeparator: { $0 == "-" || $0 == "_" }).first.map { $0.lowercased() }
        return primary ?? "en"
    }

    func raw(_ method: String, _ path: String, body: Data?, contentType: String = "application/json", query: [URLQueryItem] = []) async throws -> Data {
        let endpoint = try await route.resolve()
        var url = endpoint.base.appending(path: path)
        if !query.isEmpty, var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) {
            // Everything but the unreserved characters is escaped, so `+`, `&` and `=` in a file name stay its own.
            let unreserved = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")
            parts.percentEncodedQuery = query
                .map { "\($0.name)=\($0.value?.addingPercentEncoding(withAllowedCharacters: unreserved) ?? "")" }
                .joined(separator: "&")
            url = parts.url ?? url
        }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue(Api.language, forHTTPHeaderField: "Accept-Language")
        if !endpoint.key.isEmpty {
            req.setValue("Bearer \(endpoint.key)", forHTTPHeaderField: "Authorization")
        }
        if let body {
            req.httpBody = body
            req.setValue(contentType, forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await URLSession.shared.data(for: req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let message = (try? JSONDecoder().decode(ApiError.self, from: data))?.message ?? "The server answered \(status)."
            throw ServerError(message: message, status: status)
        }
        return data
    }
}

/// Keeps one WebSocket open, subscribing with `since` = the store's last rev, and reconnects when it drops.
@MainActor
public final class Feed {
    let route: ServerRoute
    let store: ChatStore
    let unauthorized: @MainActor () -> Void
    var task: Task<Void, Never>?
    /// The socket open now, closed by `stop`: cancelling the task alone leaves it receiving.
    var socket: URLSessionWebSocketTask?

    /// `unauthorized` runs once, and the connection stops, when the server no longer takes the key.
    public convenience init(endpoint: Endpoint, store: ChatStore, unauthorized: @escaping @MainActor () -> Void = {}) {
        self.init(route: ServerRoute(endpoint), store: store, unauthorized: unauthorized)
    }

    public init(route: ServerRoute, store: ChatStore, unauthorized: @escaping @MainActor () -> Void = {}) {
        self.route = route
        self.store = store
        self.unauthorized = unauthorized
    }

    public func start() {
        guard task == nil else { return }
        task = Task { await run() }
    }

    public func stop() {
        task?.cancel()
        task = nil
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
    }

    /// Opens the socket anew at once, for an app back on the screen: one left from before the phone slept may be
    /// cut without having closed, and would otherwise be found out only by the next missed pong.
    public func wake() {
        guard task != nil else { return }
        stop()
        start()
    }

    /// How often the feed asks the server for a pong, and how long the answer may take before the socket is taken
    /// for cut. URLSession answers the server's own pings without telling the feed, so silence alone says nothing.
    static let pingEvery: Duration = .seconds(20)
    static let pongWithin: Duration = .seconds(10)

    /// Pings `ws` while it is open and cuts it when a pong does not come in time, so `receive` fails and the feed
    /// opens a new one.
    private func keepAlive(_ ws: URLSessionWebSocketTask) -> Task<Void, Never> {
        Task {
            while !Task.isCancelled {
                try? await Task.sleep(for: Feed.pingEvery)
                if Task.isCancelled { return }
                if await !Feed.pinged(ws, within: Feed.pongWithin) {
                    ws.cancel(with: .goingAway, reason: nil)
                    return
                }
            }
        }
    }

    /// Whether `ws` answered a ping within `within`.
    nonisolated static func pinged(_ ws: URLSessionWebSocketTask, within: Duration) async -> Bool {
        await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
            let once = Once(continuation)
            ws.sendPing { error in once.resume(error == nil) }
            Task {
                try? await Task.sleep(for: within)
                once.resume(false)
            }
        }
    }

    func run() async {
        var wait = 0.5
        while !Task.isCancelled {
            // A relayed server may be at another port, with another session, after the drop.
            guard let endpoint = try? await route.resolve() else {
                store.connected = false
                try? await Task.sleep(for: .seconds(wait))
                wait = min(wait * 2, 10)
                continue
            }
            var components = URLComponents(url: endpoint.base.appending(path: "/api/ws"), resolvingAgainstBaseURL: false)!
            components.scheme = endpoint.base.scheme == "https" ? "wss" : "ws"
            var req = URLRequest(url: components.url!)
            req.setValue("Bearer \(endpoint.key)", forHTTPHeaderField: "Authorization")
            let ws = URLSession.shared.webSocketTask(with: req)
            ws.resume()
            socket = ws
            let alive = keepAlive(ws)
            defer { alive.cancel() }
            do {
                let sub = ClientMsg.subscribe(ClientMsgSubscribe(since: store.lastRev))
                try await ws.send(.string(String(decoding: try JSONEncoder().encode(sub), as: UTF8.self)))
                receiving: while true {
                    let message = try await ws.receive()
                    // Stopped meanwhile: what this socket brings is the next one's to bring.
                    if Task.isCancelled { return }
                    store.connected = true
                    store.problem = nil
                    wait = 0.5
                    switch message {
                    case .string(let s): store.apply(json: Data(s.utf8))
                    case .data(let d): store.apply(json: d)
                    @unknown default: break
                    }
                    if store.startOver {
                        // What was kept is gone; this socket subscribed from its rev, so a new one asks for all.
                        store.startOver = false
                        ws.cancel(with: .normalClosure, reason: nil)
                        wait = 0
                        break receiving
                    }
                }
            } catch {
                // A stopped feed (a new one may run already) leaves the store to that one.
                if Task.isCancelled { return }
                store.connected = false
                store.problem = error.localizedDescription
                ws.cancel(with: .goingAway, reason: nil)
                // A refused upgrade looks like any dropped socket; ask over HTTP whether the key still works.
                if await keyRefused(ws, endpoint) {
                    task = nil
                    unauthorized()
                    return
                }
            }
            try? await Task.sleep(for: .seconds(wait))
            wait = min(wait * 2, 10)
        }
    }

    func keyRefused(_ ws: URLSessionWebSocketTask, _ endpoint: Endpoint) async -> Bool {
        if (ws.response as? HTTPURLResponse)?.statusCode == 401 { return true }
        do {
            _ = try await Api(endpoint: endpoint).raw("GET", "/api/sessions", body: nil)
            return false
        } catch let error as ServerError {
            return error.unauthorized
        } catch {
            return false
        }
    }
}

private struct Reaction: Encodable {
    let emoji: String?
}

private struct Pin: Encodable {
    let message: String?
}

/// Resumes a continuation once, whichever of its callers comes first.
final class Once: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<Bool, Never>?

    init(_ continuation: CheckedContinuation<Bool, Never>) {
        self.continuation = continuation
    }

    func resume(_ value: Bool) {
        lock.lock()
        let waiting = continuation
        continuation = nil
        lock.unlock()
        waiting?.resume(returning: value)
    }
}

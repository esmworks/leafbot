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

    /// The server no longer knows this device's key: its session was ended or the person removed.
    public var unauthorized: Bool { status == 401 }
}

/// HTTP commands.
public struct Api: Sendable {
    public let endpoint: Endpoint

    public init(endpoint: Endpoint) {
        self.endpoint = endpoint
    }

    public func state() async throws -> ServerState {
        try await call("GET", "/api/state", body: Optional<SendMessage>.none)
    }

    /// Sends a person's message; `files` are ids from `upload`, and with files the text may be empty.
    public func send(chat: String, nonce: String, text: String, files: [String] = []) async throws -> Sent {
        try await call("POST", "/api/chats/\(chat)/messages", body: SendMessage(clientNonce: nonce, text: text, files: files.isEmpty ? nil : files))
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

    public func notes(bot: String) async throws -> Notes {
        try await call("GET", "/api/bots/\(bot)/notes", body: Optional<EditChat>.none)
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

    /// The language of the app's screens; the server's refusals come in it too, whatever the phone is set to.
    public static let language = "tr"

    func raw(_ method: String, _ path: String, body: Data?, contentType: String = "application/json", query: [URLQueryItem] = []) async throws -> Data {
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
public final class Connection {
    let endpoint: Endpoint
    let store: ChatStore
    let unauthorized: @MainActor () -> Void
    var task: Task<Void, Never>?

    /// `unauthorized` runs once, and the connection stops, when the server no longer takes the key.
    public init(endpoint: Endpoint, store: ChatStore, unauthorized: @escaping @MainActor () -> Void = {}) {
        self.endpoint = endpoint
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
    }

    func run() async {
        var wait = 0.5
        while !Task.isCancelled {
            var components = URLComponents(url: endpoint.base.appending(path: "/api/ws"), resolvingAgainstBaseURL: false)!
            components.scheme = endpoint.base.scheme == "https" ? "wss" : "ws"
            var req = URLRequest(url: components.url!)
            req.setValue("Bearer \(endpoint.key)", forHTTPHeaderField: "Authorization")
            let ws = URLSession.shared.webSocketTask(with: req)
            ws.resume()
            do {
                let sub = ClientMsg.subscribe(ClientMsgSubscribe(since: store.lastRev))
                try await ws.send(.string(String(decoding: try JSONEncoder().encode(sub), as: UTF8.self)))
                while true {
                    let message = try await ws.receive()
                    store.connected = true
                    store.problem = nil
                    wait = 0.5
                    switch message {
                    case .string(let s): store.apply(json: Data(s.utf8))
                    case .data(let d): store.apply(json: d)
                    @unknown default: break
                    }
                }
            } catch {
                store.connected = false
                store.problem = error.localizedDescription
                ws.cancel(with: .goingAway, reason: nil)
                // A refused upgrade looks like any dropped socket; ask over HTTP whether the key still works.
                if await keyRefused(ws) {
                    task = nil
                    unauthorized()
                    return
                }
            }
            try? await Task.sleep(for: .seconds(wait))
            wait = min(wait * 2, 10)
        }
    }

    func keyRefused(_ ws: URLSessionWebSocketTask) async -> Bool {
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

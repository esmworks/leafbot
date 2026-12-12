import Foundation
import Security

/// What the app leaves in the app group for its share extension, which runs on its own when something is shared to
/// OpenRustBot: the open server's bots, each with the chat a share goes to. It holds no key; the key of a server with
/// an address is in the group's Keychain (`ShareKey`).
public struct ShareDirectory: Codable, Sendable, Equatable {
    public struct Bot: Codable, Sendable, Equatable, Identifiable {
        public var id: String
        public var name: String
        /// `#rrggbb`, for the round mark beside the name.
        public var color: String?
        /// The bot's chat with the latest words, where a share is written.
        public var chat: String

        public init(id: String, name: String, color: String?, chat: String) {
            self.id = id
            self.name = name
            self.color = color
            self.chat = chat
        }
    }

    public static let version = 1

    public var version: Int
    public var server: String
    public var serverName: String
    /// The bots with a chat, the ones with the latest words first.
    public var bots: [Bot]

    public init(server: String, serverName: String, bots: [Bot]) {
        version = Self.version
        self.server = server
        self.serverName = serverName
        self.bots = bots
    }

    static let file = "share-directory.json"

    public static func load() -> ShareDirectory? {
        guard let url = ShareQueue.container?.appendingPathComponent(file), let data = try? Data(contentsOf: url),
              let directory = try? JSONDecoder().decode(ShareDirectory.self, from: data), directory.version == version
        else { return nil }
        return directory
    }

    /// Written when the bots change; nothing is written when it is the same as before.
    public func save() {
        guard let url = ShareQueue.container?.appendingPathComponent(Self.file), Self.load() != self,
              let data = try? JSONEncoder().encode(self) else { return }
        try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    public static func forget() {
        guard let url = ShareQueue.container?.appendingPathComponent(file) else { return }
        try? FileManager.default.removeItem(at: url)
    }

    /// The chat the person shared to last, offered first next time.
    public static var lastChat: String? {
        get { UserDefaults(suiteName: SealKeyStore.group)?.string(forKey: "shareLastChat") }
        set { UserDefaults(suiteName: SealKeyStore.group)?.set(newValue, forKey: "shareLastChat") }
    }
}

/// A copy of the open server's address and key, for a server reached directly, in the Keychain group the app shares
/// with its extensions: the share extension sends with it while the app is closed. A server through the relay has
/// none; its shares wait for the app.
public enum ShareKey {
    static let service = "com.openrustbot.phone.share"
    static let account = "server"

    struct Kept: Codable {
        var server: String
        var credentials: Credentials
    }

    /// The key of `server`, when the one kept is that server's.
    public static func load(server: String) -> Credentials? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessGroup as String: SealKeyStore.group,
            kSecReturnData as String: true,
        ]
        var out: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess, let data = out as? Data,
              let kept = try? JSONDecoder().decode(Kept.self, from: data), kept.server == server else { return nil }
        return kept.credentials
    }

    /// Keeps `credentials` for `server`, or forgets the key with none. A build signed without the group keeps
    /// nothing, and its shares wait for the app.
    public static func save(server: String, credentials: Credentials?) {
        guard let credentials else { return forget() }
        guard load(server: server) != credentials, let data = try? JSONEncoder().encode(Kept(server: server, credentials: credentials)) else { return }
        forget()
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessGroup as String: SealKeyStore.group,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String: data,
        ]
        SecItemAdd(item as CFDictionary, nil)
    }

    public static func forget() {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessGroup as String: SealKeyStore.group,
        ]
        SecItemDelete(query as CFDictionary)
    }
}

/// A share the extension could not send, kept in the app group until the app sends it: its words and copies of its
/// files, under the nonce the message goes with, so a share the extension did get to the server is not sent twice.
public struct QueuedShare: Codable, Sendable, Identifiable {
    public struct File: Codable, Sendable {
        /// The copy's name in the share's folder, and the name the message gives it.
        public var name: String
        public var mime: String

        public init(name: String, mime: String) {
            self.name = name
            self.mime = mime
        }
    }

    public var id: String
    public var server: String
    public var chat: String
    public var text: String
    public var files: [File]

    public init(id: String, server: String, chat: String, text: String, files: [File]) {
        self.id = id
        self.server = server
        self.chat = chat
        self.text = text
        self.files = files
    }

    /// The share's folder, where its files are.
    public var folder: URL? { ShareQueue.folder(id) }
}

public enum ShareQueue {
    public static var container: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: SealKeyStore.group)
    }

    static let manifest = "share.json"

    /// A new share's folder, made empty.
    public static func folder(_ id: String) -> URL? {
        container?.appendingPathComponent("shares", isDirectory: true).appendingPathComponent(id, isDirectory: true)
    }

    /// Writes the share's words and names once its files are in its folder; only then does the app see it.
    public static func add(_ share: QueuedShare) throws {
        guard let folder = folder(share.id) else { throw CocoaError(.fileNoSuchFile) }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try JSONEncoder().encode(share).write(to: folder.appendingPathComponent(manifest), options: .atomic)
    }

    /// The shares waiting for `server`, oldest first.
    public static func waiting(server: String) -> [QueuedShare] {
        guard let root = container?.appendingPathComponent("shares", isDirectory: true),
              let folders = try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: [.creationDateKey]) else { return [] }
        return folders
            .compactMap { folder -> (QueuedShare, Date)? in
                guard let data = try? Data(contentsOf: folder.appendingPathComponent(manifest)),
                      let share = try? JSONDecoder().decode(QueuedShare.self, from: data), share.server == server else { return nil }
                let made = (try? folder.resourceValues(forKeys: [.creationDateKey]))?.creationDate ?? .distantPast
                return (share, made)
            }
            .sorted { $0.1 < $1.1 }
            .map(\.0)
    }

    public static func remove(_ id: String) {
        guard let folder = folder(id) else { return }
        try? FileManager.default.removeItem(at: folder)
    }

    /// The shares of a server the phone left: they can no longer reach it.
    public static func forget(server: String) {
        for share in waiting(server: server) { remove(share.id) }
    }

    /// Sends `share` through `api`: each file goes up, then the message names them, with the share's own nonce.
    public static func send(_ share: QueuedShare, with api: Api) async throws {
        guard let folder = share.folder else { throw CocoaError(.fileNoSuchFile) }
        var ids: [String] = []
        for file in share.files {
            // One file at a time, so a few large ones are never all held at once.
            let data = try Data(contentsOf: folder.appendingPathComponent(file.name), options: .mappedIfSafe)
            ids.append(try await api.upload(name: file.name, mime: file.mime, data: data).id)
        }
        _ = try await api.send(chat: share.chat, nonce: share.id, text: share.text, files: ids)
    }
}

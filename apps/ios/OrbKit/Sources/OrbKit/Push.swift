import CryptoKit
import Foundation
import Security

/// A notice's own words, opened on the phone. The relay that carries the notice to Apple only ever has the sealed
/// text; the server seals it with a key this phone made for it and keeps nowhere else.
public struct OpenedNotice: Sendable, Equatable {
    public var title: String
    public var body: String
    public var chat: String?
}

public enum NoticeSeal {
    /// Opens the server's `sealed` text: base64url of `0x01 ‖ nonce(12) ‖ AES-256-GCM ciphertext ‖ tag(16)`, the
    /// version byte also bound as associated data so a later format cannot be read as this one.
    public static func open(_ sealed: String, key: Data) -> OpenedNotice? {
        guard key.count == 32, let bytes = fromBase64url(sealed), bytes.count >= 1 + 12 + 16, bytes.first == 1,
              let box = try? AES.GCM.SealedBox(combined: bytes.dropFirst()),
              let plain = try? AES.GCM.open(box, using: SymmetricKey(data: key), authenticating: Data([1])),
              let json = try? JSONSerialization.jsonObject(with: plain) as? [String: Any],
              let title = json["t"] as? String, let body = json["b"] as? String
        else { return nil }
        return OpenedNotice(title: title, body: body, chat: json["c"] as? String)
    }

    public static func base64url(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    static func fromBase64url(_ text: String) -> Data? {
        var s = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        s += String(repeating: "=", count: (4 - s.count % 4) % 4)
        return Data(base64Encoded: s)
    }

    /// The APNs token as the server takes it.
    public static func hex(_ token: Data) -> String {
        token.map { String(format: "%02x", $0) }.joined()
    }
}

/// The key the phone seals its notices with, one per paired server. It is kept in the Keychain group the app shares
/// with its notification extension, which opens the notices before they are shown. A phone paired to another server
/// makes a new one, so the old server's notices can no longer be read.
public enum SealKeyStore {
    /// The app group, also the Keychain access group shared with the extension.
    public static let group = "group.com.openrustbot.phone"
    static let service = "com.openrustbot.phone.seal"
    static let account = "notices"

    public static func load() -> Data? {
        for group in [group, nil] as [String?] {
            var query: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: service,
                kSecAttrAccount as String: account,
                kSecReturnData as String: true,
            ]
            if let group { query[kSecAttrAccessGroup as String] = group }
            var out: AnyObject?
            if SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess, let data = out as? Data, data.count == 32 {
                return data
            }
        }
        return nil
    }

    /// The kept key, or a new one.
    public static func make() -> Data {
        if let key = load() { return key }
        let key = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
        // Without the group (a build signed without it) the app still keeps the key; the extension then cannot
        // open the notices and shows the relay's own plain words instead.
        for group in [group, nil] as [String?] {
            var item: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: service,
                kSecAttrAccount as String: account,
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
                kSecValueData as String: key,
            ]
            if let group { item[kSecAttrAccessGroup as String] = group }
            if SecItemAdd(item as CFDictionary, nil) == errSecSuccess { break }
        }
        return key
    }

    public static func delete() {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
        SecItemDelete(query as CFDictionary)
    }
}

extension Api {
    /// Gives the server this phone's APNs token and its seal key; the answer names the phone as the relay knows it.
    public func registerPush(_ phone: PushRegister) async throws -> PushDevice {
        try await call("PUT", "/api/push/device", body: phone)
    }

    /// Hands the server a Live Activity's push token so it can move the activity on as the chat's work goes.
    public func startActivity(chat: String, _ start: ActivityStart) async throws -> ActivityStarted {
        try await call("PUT", "/api/chats/\(chat)/activity", body: start)
    }
}

/// A chat link the app opens: `openrustbot://chat/<id>`, from a notice or a Live Activity. It keeps the app's own
/// scheme so the older OpenRustBot app, which also answers `leafbot://`, never gets it.
public func chatLink(_ chat: String) -> URL? {
    var parts = URLComponents()
    parts.scheme = ownScheme
    parts.host = "chat"
    parts.path = "/" + chat
    return parts.url
}

/// The chat a link opens: the app's own `openrustbot://chat/<id>`, or a shared `leafbot://chat/<id>` or
/// `leafbot://thread/<id>`, the older app's word for a chat.
public func chat(fromLink url: URL) -> String? {
    guard let scheme = url.scheme, let host = url.host() else { return nil }
    let known = scheme == ownScheme ? host == "chat" : scheme == linkScheme && (host == "chat" || host == "thread")
    guard known else { return nil }
    let id = url.path().trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    // One path part of plain characters, the way the server names chats; nothing that walks elsewhere.
    let plain = !id.isEmpty && id.count <= 64 && id.unicodeScalars.allSatisfy { $0.isASCII && ($0.properties.isAlphabetic || ("0"..."9").contains($0) || $0 == "-" || $0 == "_") }
    return plain ? id : nil
}

#if os(iOS)
import ActivityKit

/// A chat's work while it runs, on the Lock Screen and in the Dynamic Island. The server moves it on: `phase` is
/// `working`, `waiting`, `done`, `failed` or `stopped`, and `since` when the work began, in unix seconds (a plain
/// number, since the server writes the state as JSON and a `Date` would be read against another epoch).
public struct TurnAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable, Sendable {
        public var phase: String
        public var since: Double

        public init(phase: String, since: Double) {
            self.phase = phase
            self.since = since
        }
    }

    public var bot: String
    public var chat: String

    public init(bot: String, chat: String) {
        self.bot = bot
        self.chat = chat
    }
}
#endif

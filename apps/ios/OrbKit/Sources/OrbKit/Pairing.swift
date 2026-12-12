import Foundation
import Security

/// The scheme of links people see and share, after the product's name.
public let linkScheme = "leafbot"
/// Links the app writes for itself, and pairing links from before the name: the older OpenRustBot app also answers
/// `leafbot://`, so a link only this app must open uses this one.
public let ownScheme = "openrustbot"

extension PairCode {
    /// The link in the QR code: `leafbot://pair?url=…&code=…&server=…`, the same the server's other clients
    /// make (`PairCode::to_link`). One written with `openrustbot://` before still pairs.
    public init?(link: String) {
        guard let parts = URLComponents(string: link.trimmingCharacters(in: .whitespacesAndNewlines)),
              let scheme = parts.scheme, [linkScheme, ownScheme].contains(scheme), parts.host == "pair" else { return nil }
        let items = parts.queryItems ?? []
        func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
        guard let url = value("url"), let code = value("code"), !code.isEmpty,
              let base = URL(string: url), base.scheme == "http" || base.scheme == "https" else { return nil }
        self.init(url: url, server: value("server"), code: code)
    }

    public var link: String {
        var parts = URLComponents()
        parts.scheme = linkScheme
        parts.host = "pair"
        parts.queryItems = [URLQueryItem(name: "url", value: url), URLQueryItem(name: "code", value: code)]
            + (server.map { [URLQueryItem(name: "server", value: $0)] } ?? [])
        return parts.string ?? ""
    }
}

/// What this device keeps to reach its server: the address and the device's own session key.
public struct Credentials: Codable, Sendable, Hashable {
    public var url: String
    public var token: String
    /// The device's session on the server, to sign out; none for the owner's access key typed by hand.
    public var session: String?

    public init(url: String, token: String, session: String? = nil) {
        self.url = url
        self.token = token
        self.session = session
    }

    public var endpoint: Endpoint? {
        URL(string: url).map { Endpoint(base: $0, key: token) }
    }
}

/// The device's key stays in the Keychain, readable only on this device after its first unlock.
public enum CredentialStore {
    static let service = "com.openrustbot.phone"
    static let account = "server"

    public static func load() -> Credentials? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
        ]
        var out: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return try? JSONDecoder().decode(Credentials.self, from: data)
    }

    public static func save(_ credentials: Credentials) throws {
        delete()
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String: try JSONEncoder().encode(credentials),
        ]
        let status = SecItemAdd(item as CFDictionary, nil)
        guard status == errSecSuccess else { throw ServerError(message: "The key could not be kept on this device (\(status)).") }
    }

    public static func delete() {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
        SecItemDelete(query as CFDictionary)
    }
}

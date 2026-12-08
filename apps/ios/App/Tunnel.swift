import Foundation
import OrbKit
import PhoneTunnel
import UIKit

/// The relay tunnel to a server of the person's leafbot.app account, kept by the Rust library the desktop uses too. The
/// app talks to the server at the loopback port the tunnel names; after the connection drops the tunnel is made again
/// on another port with another session, so the app asks where the server is before each request.
final class Tunnels: @unchecked Sendable {
    static let shared = Tunnels()

    private let lock = NSLock()
    /// The one tunnel kept, and the account server it goes to: the phone shows one server at a time.
    private var kept: (server: String, handle: UInt64)?

    /// Where requests to `server` go now, the phone named `device` to it, opening the tunnel when there is none and waiting up to `wait` for it.
    func endpoint(server: String, device: String, wait: Duration = .seconds(30)) async throws -> Endpoint {
        let handle = try open(server, device: device)
        let state = await Task.detached { Self.state(handle, wait: wait) }.value
        switch state {
        case .up(let endpoint): return endpoint
        case .connecting: throw ServerError(message: String(localized: "The server did not answer through leafbot.app in time."))
        case .down(let why): throw ServerError(message: why)
        case .over(let why):
            // Trying again cannot help; the next request opens a new one, after the person has done something.
            close()
            throw ServerError(message: why, status: why == Self.signedOutWords ? 401 : 0)
        }
    }

    /// Ends the tunnel, when the phone opens another server.
    func close() {
        let gone = lock.withLock { () -> UInt64? in
            defer { kept = nil }
            return kept?.handle
        }
        if let gone { lb_tunnel_close(gone) }
    }

    private func open(_ server: String, device: String) throws -> UInt64 {
        if let handle = lock.withLock({ kept?.server == server ? kept?.handle : nil }) { return handle }
        close()
        let keys = AccountKeys.load()
        guard let token = keys.signIn?.token else { throw ServerError(message: Self.signedOutWords, status: 401) }
        // The key is made once and kept, so the servers keep knowing this phone.
        try keys.save()
        let handle = keys.deviceKey.withUnsafeBytes { key in
            lb_tunnel_open(nil, nil, token, server, key.bindMemory(to: UInt8.self).baseAddress, device)
        }
        guard handle != 0 else { throw ServerError(message: String(localized: "The connection through leafbot.app could not start.")) }
        lock.withLock { kept = (server, handle) }
        return handle
    }

    enum State {
        case connecting
        case up(Endpoint)
        case down(String)
        case over(String)
    }

    /// Blocks while the tunnel connects, so it runs off the main actor.
    private static func state(_ handle: UInt64, wait: Duration) -> State {
        let ms = UInt64(wait.components.seconds * 1000)
        guard let raw = lb_tunnel_state(handle, ms) else { return .down(String(localized: "The connection through leafbot.app ended.")) }
        defer { lb_string_free(raw) }
        guard let object = try? JSONSerialization.jsonObject(with: Data(String(cString: raw).utf8)) as? [String: Any] else {
            return .connecting
        }
        let trouble = object["trouble"] as? [String: Any]
        switch object["state"] as? String {
        case "up":
            guard let base = (object["base"] as? String).flatMap(URL.init(string:)), let token = object["token"] as? String else {
                return .connecting
            }
            return .up(Endpoint(base: base, key: token))
        case "down": return .down(words(trouble))
        case "over": return .over(words(trouble))
        default: return .connecting
        }
    }

    static let signedOutWords = String(localized: "This phone is signed out of leafbot.app; sign in again in Settings.")

    /// Why there is no tunnel, in the person's language; the library gives a code.
    static func words(_ trouble: [String: Any]?) -> String {
        switch trouble?["code"] as? String {
        case "offline": String(localized: "The server is not connected to leafbot.app; is it running?")
        case "ticket": String(localized: "The server did not accept the ticket.")
        case "proof": String(localized: "The server did not accept this phone's proof.")
        case "access", "noAccess": String(localized: "You no longer have access to this server.")
        case "expired": String(localized: "The connection was not renewed in time.")
        case "busy": String(localized: "The server is busy.")
        case "notTheServer": String(localized: "The other end could not prove it is the server, so the connection was not used.")
        case "silent": String(localized: "The server does not answer this app's connection; it may be another program or an older version.")
        case "signedOut": signedOutWords
        default: (trouble?["why"] as? String) ?? String(localized: "The connection through leafbot.app failed.")
        }
    }
}

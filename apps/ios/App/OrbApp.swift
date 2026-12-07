import OrbKit
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// The device's key to its server lives in the Keychain. It comes from pairing: the QR code the desktop shows, or
/// the same link opened or pasted (`leafbot://pair?...`, or `openrustbot://pair?...` from before). Typing the address
/// and the owner's access key is the fallback. Launch arguments `-serverURL` and `-accessKey` set them too, for the
/// simulator.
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
                if let credentials, !Self.showsPairing {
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

    /// `-pairingScreen YES` shows the pairing screen over a paired phone without forgetting its key, to look at it
    /// in a development build.
    static var showsPairing: Bool {
        #if DEBUG
        UserDefaults.standard.bool(forKey: "pairingScreen")
        #else
        false
        #endif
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

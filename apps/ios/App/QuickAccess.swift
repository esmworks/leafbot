import LocalAuthentication
import OrbKit
import SwiftUI
import UIKit

// MARK: - Home screen quick actions

/// The chats a press on the app's icon offers: the ones with the latest words, so the person goes straight back to
/// where they were talking.
enum QuickActions {
    static let openChat = "open-chat"
    /// The most the home screen shows comfortably.
    static let most = 4

    /// Puts the chats with the latest words on the app's icon.
    @MainActor static func update(_ store: ChatStore) {
        let recent = store.latest.values
            .filter { $0.listable }
            .sorted { $0.createdAt > $1.createdAt }
            .compactMap { m in store.chats.first { $0.id == m.chat && $0.archived != true } }
            .prefix(most)
        UIApplication.shared.shortcutItems = recent.map { chat in
            let bot = store.bots.first { $0.id == chat.bot }
            return UIApplicationShortcutItem(
                type: openChat,
                localizedTitle: bot?.name ?? chat.title,
                localizedSubtitle: bot?.name == chat.title ? nil : chat.title,
                icon: UIApplicationShortcutIcon(systemImageName: "bubble.left"),
                userInfo: ["chat": chat.id as NSString]
            )
        }
    }

    /// Opens the chat a quick action names, as a tapped notice does.
    @MainActor static func perform(_ item: UIApplicationShortcutItem) -> Bool {
        guard item.type == openChat, let chat = item.userInfo?["chat"] as? String else { return false }
        Notices.shared.opened = chat
        return true
    }
}

/// The scene's delegate, which the system tells of a quick action: at launch, and while the app runs.
final class QuickActionScene: NSObject, UIWindowSceneDelegate {
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        if let item = connectionOptions.shortcutItem {
            Task { @MainActor in _ = QuickActions.perform(item) }
        }
    }

    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem) async -> Bool {
        await QuickActions.perform(shortcutItem)
    }
}

// MARK: - Face ID lock

/// Whether the app asks for Face ID (or the phone's code) each time it comes back to the screen, so someone holding the
/// unlocked phone does not read the chats.
enum AppLock {
    static let key = "lockWithFaceID"

    /// What the phone can lock with, named for the person; none when it has no face, finger or code set.
    static var method: String? {
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { return nil }
        switch context.biometryType {
        case .faceID: return "Face ID"
        case .touchID: return "Touch ID"
        case .opticID: return "Optic ID"
        default: return String(localized: "Passcode")
        }
    }

    /// Asks the person to prove they are the phone's owner.
    static func unlock() async -> Bool {
        let context = LAContext()
        return (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: String(localized: "Unlock Leaf Bot"))) ?? false
    }
}

/// Covers the app while it is locked; it locks when it leaves the screen and asks at once when it comes back.
struct LockCover: ViewModifier {
    @AppStorage(AppLock.key) private var on = false
    @Environment(\.scenePhase) private var phase
    @State private var locked = UserDefaults.standard.bool(forKey: AppLock.key)
    @State private var asking = false

    func body(content: Content) -> some View {
        content
            .overlay {
                // Also over the app switcher's picture of it, which is taken once the app is inactive.
                if on && (locked || phase != .active) {
                    ZStack {
                        Palette.background.ignoresSafeArea()
                        VStack(spacing: 16) {
                            Mark()
                            Button(String(localized: "Unlock")) { Task { await ask() } }
                                .buttonStyle(SoftButton())
                                .opacity(locked && phase == .active ? 1 : 0)
                        }
                    }
                }
            }
            .onChange(of: phase) {
                if phase == .background && on { locked = true }
                if phase == .active && locked { Task { await ask() } }
            }
            .task { if locked && on { await ask() } }
    }

    func ask() async {
        guard !asking else { return }
        asking = true
        defer { asking = false }
        if await AppLock.unlock() { locked = false }
    }
}

extension View {
    func lockCover() -> some View { modifier(LockCover()) }
}

/// The settings' switch for the lock, where the phone has something to lock with.
struct LockSection: View {
    @AppStorage(AppLock.key) private var on = false

    var body: some View {
        if let method = AppLock.method {
            PageSection(
                title: String(localized: "Privacy"),
                footer: String(localized: "Leaf Bot asks for \(method) each time it comes back to the screen.")
            ) {
                ToggleRow(label: String(localized: "Lock with \(method)"), isOn: Binding(get: { on }, set: { want in
                    // Turning it off is proven first, so someone holding the phone cannot.
                    if want { on = true } else { Task { if await AppLock.unlock() { on = false } } }
                }))
            }
        }
    }
}

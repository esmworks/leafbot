import OrbKit
import SwiftUI
import UIKit

/// A page reached from the list or a chat: its sections down a scroll, on the page's ground.
struct Page<Content: View>: View {
    let title: String
    @ViewBuilder let content: Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) { content }
                .padding(16)
                .padding(.bottom, 24)
        }
        .background(Palette.background)
        .pageBar(title)
    }
}

struct SettingsView: View {
    let credentials: Credentials
    let me: Person?
    let signOut: () -> Void
    @State private var asking = false

    var body: some View {
        Page(title: String(localized: "Settings")) {
            PageSection(title: String(localized: "Server")) {
                PageRow(label: String(localized: "Address"), value: credentials.endpoint?.base.host() ?? credentials.url)
                if let me {
                    RowDivider()
                    PageRow(label: String(localized: "Person"), value: me.name)
                }
            }
            if Notices.shared.refused {
                PageSection(
                    title: String(localized: "Notifications"),
                    footer: String(localized: "Notifications are not allowed. Allow them to hear when bots answer or are waiting for you.")
                ) {
                    PageRow(label: String(localized: "Open the phone's settings")) {
                        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                    }
                }
            }
            PageSection(footer: String(localized: "To connect again, show a new QR code on the desktop.")) {
                PageRow(label: String(localized: "Sign out this device"), symbol: "rectangle.portrait.and.arrow.right", destructive: true) {
                    asking = true
                }
            }
        }
        .confirmationDialog(String(localized: "Sign out this device"), isPresented: $asking, titleVisibility: .visible) {
            Button("Sign out this device", role: .destructive) { signOut() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("To connect again, show a new QR code on the desktop.")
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

    var body: some View {
        Page(title: bot.name) {
            VStack(spacing: 10) {
                BotAvatar(id: bot.id, name: bot.name, avatar: bot.avatar, color: bot.color, size: 80)
                Text(bot.name).font(.system(size: 22, weight: .semibold)).foregroundStyle(Palette.foreground)
                if let about = bot.description, !about.isEmpty {
                    Text(about).font(.system(size: 16)).foregroundStyle(Palette.mutedText).multilineTextAlignment(.center)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.top, 8)
            PageSection {
                PageRow(label: String(localized: "Engine"), value: bot.engine ?? "claude")
                RowDivider()
                PageRow(label: String(localized: "Model"), value: bot.model ?? String(localized: "Default"))
                if let owner = bot.owner, owner != me.id {
                    RowDivider()
                    PageRow(label: String(localized: "Owner"), value: name(owner))
                }
                if bot.manager == true {
                    RowDivider()
                    PageRow(label: String(localized: "Manager bot: reads the chats of its other bots"), symbol: "checkmark.shield")
                }
            }
            if let instructions = bot.instructions, !instructions.isEmpty {
                PageSection(title: String(localized: "Instructions")) {
                    Text(instructions)
                        .font(.system(size: 16))
                        .foregroundStyle(Palette.foreground)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(16)
                }
            }
            if let shares = bot.shares, !shares.isEmpty {
                PageSection(title: String(localized: "Shared with")) {
                    ForEach(Array(shares.enumerated()), id: \.offset) { i, share in
                        if i > 0 { RowDivider() }
                        PageRow(label: share.person.map(name) ?? String(localized: "Everyone"),
                                value: share.level == .edit ? String(localized: "Can chat and edit") : String(localized: "Can chat"))
                    }
                }
            }
            if !routines.isEmpty {
                PageSection(title: String(localized: "Routines")) {
                    ForEach(Array(routines.enumerated()), id: \.element.id) { i, r in
                        if i > 0 { RowDivider() }
                        PageRow(label: r.name, value: r.enabled ? String(localized: "On") : String(localized: "Off"))
                    }
                }
            }
            PageSection(
                title: String(localized: "Memory"),
                footer: String(localized: "Notes are yours alone; people the bot is shared with cannot see them.")
            ) {
                if notes.isEmpty {
                    PageRow(label: problem ?? String(localized: "No notes about your work with this bot."))
                }
                ForEach(Array(notes.enumerated()), id: \.element.id) { i, note in
                    if i > 0 { RowDivider() }
                    PageRow(label: note.text, symbol: note.essential ? "pin" : "note.text")
                }
            }
        }
        .task {
            do {
                notes = try await api.notes(bot: bot.id).notes
            } catch {
                problem = error.localizedDescription
            }
        }
    }

    func name(_ person: String) -> String {
        people.first { $0.id == person }?.name ?? String(localized: "Someone")
    }
}

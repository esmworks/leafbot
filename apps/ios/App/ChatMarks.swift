import OrbKit
import SwiftUI

/// What a chat draws for what happened in it rather than what was said: a routine's run, a routine made or changed, a
/// message between two bots, the line naming a bot over its message, and the header of a chat between two bots. Which
/// messages draw a line and its words are decided in OrbKit's `Marks`.
extension MarkWords {
    /// The words before the line's name.
    var lead: String {
        switch self {
        case .runGoing: String(localized: "Running routine")
        case .runDone: String(localized: "Routine ran")
        case .routineCreated: String(localized: "Routine created")
        case .routineUpdated: String(localized: "Routine updated")
        case .routineDeleted: String(localized: "Routine deleted")
        case .routineStopped: String(localized: "Routine turned off after failing again and again")
        case .sentTo: String(localized: "Message sent to")
        case .answeredBy: String(localized: "Answer from")
        case .cameFrom: String(localized: "Message from")
        }
    }
}

/// A small centred line between the messages: the words, then the routine or the other bot, which a tap opens.
struct ChatMarkLine: View {
    let message: ChatMessage
    let words: MarkWords
    let store: ChatStore
    /// Opens a routine by its id.
    let openRoutine: (String) -> Void
    /// Opens the chat in which two bots talk, on top of this one.
    let openChat: (String) -> Void

    var body: some View {
        HStack(spacing: 6) {
            Text(words.lead).font(.system(size: 13)).foregroundStyle(Palette.mutedText)
            target
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder var target: some View {
        switch message.event {
        case .routineRun(let r): routine(r.routine, called: r.name, gone: false)
        case .routine(let r): routine(r.routine, called: r.name, gone: r.change == .deleted)
        case .botMessage(let b): bots(b)
        default: EmptyView()
        }
    }

    /// The routine's name behind a clock; a tap opens it unless it was deleted or this app has no such routine.
    @ViewBuilder func routine(_ id: String, called: String, gone: Bool) -> some View {
        let chip = HStack(spacing: 4) {
            Glyph.clock.image(14).foregroundStyle(Palette.mutedText)
            Text(verbatim: called).font(.system(size: 13, weight: .medium)).foregroundStyle(Palette.foreground).lineLimit(1)
        }
        if !gone, store.routines.contains(where: { $0.id == id }) {
            Button { openRoutine(id) } label: { chip.contentShape(Rectangle()) }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(verbatim: called))
                .accessibilityAddTraits(.isButton)
        } else {
            chip
        }
    }

    @ViewBuilder func bots(_ b: ChatEventBotMessage) -> some View {
        let other = store.bots.first { $0.id == b.bot }
        let called = other?.name ?? String(localized: "a bot")
        Button { openChat(b.chat) } label: {
            HStack(spacing: 5) {
                if let other {
                    BotAvatar(id: other.id, name: other.name, avatar: other.avatar, color: other.color, size: 16)
                }
                Text(verbatim: called).font(.system(size: 13, weight: .medium)).foregroundStyle(Palette.foreground).lineLimit(1)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: called))
    }
}

/// The line over a bot's message that names it: its face and its name, so it reads as who speaks.
struct WhoLine: View {
    let id: String
    let name: String
    let avatar: String?
    let color: String?

    var body: some View {
        HStack(spacing: 6) {
            BotAvatar(id: id, name: name, avatar: avatar, color: color, size: 18)
            Text(verbatim: name).font(.system(size: 13, weight: .medium)).foregroundStyle(Palette.mutedText).lineLimit(1)
        }
        .padding(.top, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The toolbar pill of a chat between two bots: both faces and names with arrows between them.
struct PairPill: View {
    let from: Bot
    let to: Bot

    var body: some View {
        HStack(spacing: 8) {
            side(from)
            Glyph.arrowLeftRight.image(16).foregroundStyle(Palette.mutedText)
            side(to)
        }
        .padding(.horizontal, 6)
        .frame(maxWidth: 280)
        .frame(height: 40)
        .background(Palette.background, in: Capsule())
        .overlay(Capsule().stroke(Palette.border, lineWidth: 1))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("\(from.name) and \(to.name)"))
        .accessibilityAddTraits(.isHeader)
    }

    func side(_ bot: Bot) -> some View {
        HStack(spacing: 6) {
            BotAvatar(id: bot.id, name: bot.name, avatar: bot.avatar, color: bot.color, size: 26)
            Text(verbatim: bot.name).font(.system(size: 16, weight: .semibold)).foregroundStyle(Palette.foreground).lineLimit(1)
        }
    }
}

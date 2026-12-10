import Foundation

/// The words before a mark line's name.
public enum MarkWords: Sendable, Equatable {
    case runGoing
    case runDone
    case routineCreated
    case routineUpdated
    case routineDeleted
    case routineStopped
    case sentTo
    case answeredBy
    case cameFrom
}

/// Which messages of a chat draw a line for what happened in it rather than a bubble for what was said
/// (`ChatEvent`), and the words of each line. Every function reads the saved messages of one chat, so they can be
/// tested without a store or a screen.
public enum Marks {
    /// Whether `m` draws a line. `shown` holds the routine runs whose line is drawn already: a later step of the same
    /// run draws nothing, and neither does an event this app does not know.
    public static func draws(_ m: ChatMessage, shown: inout Set<String>) -> Bool {
        switch m.event {
        case .routineRun(let r): return shown.insert(r.run).inserted
        case .unknown, nil: return false
        default: return true
        }
    }

    /// The ids of the messages in `messages` that draw a line.
    public static func lines(_ messages: [ChatMessage]) -> Set<String> {
        var shown: Set<String> = []
        var ids: Set<String> = []
        for m in messages where m.event != nil && draws(m, shown: &shown) { ids.insert(m.id) }
        return ids
    }

    /// Whether the run that `messages[at]` started still goes: the chat has a turn running and no bot has answered since.
    public static func runGoing(_ messages: [ChatMessage], at: Int, live: Bool) -> Bool {
        guard live else { return false }
        return !messages.dropFirst(at + 1).contains { if case .bot = $0.author { true } else { false } }
    }

    /// Whether a line before `at` says a message went over the exchange chat `between`.
    public static func askedHere(_ messages: [ChatMessage], at: Int, between: String) -> Bool {
        messages.prefix(at).contains {
            if case .botMessage(let b) = $0.event, b.sent, b.chat == between { true } else { false }
        }
    }

    /// The words before the name of the line `messages[at]` draws, or none for a message that draws no line.
    public static func words(_ messages: [ChatMessage], at: Int, live: Bool) -> MarkWords? {
        guard messages.indices.contains(at) else { return nil }
        switch messages[at].event {
        case .routineRun: return runGoing(messages, at: at, live: live) ? .runGoing : .runDone
        case .routine(let r):
            switch r.change {
            case .created: return .routineCreated
            case .deleted: return .routineDeleted
            case .stopped: return .routineStopped
            default: return .routineUpdated
            }
        case .botMessage(let b):
            if b.sent { return .sentTo }
            // Where this chat sent the message first, what comes back over the same exchange is its answer.
            return askedHere(messages, at: at, between: b.chat) ? .answeredBy : .cameFrom
        case .unknown, nil: return nil
        }
    }

    /// Whether a bot's message names its bot where that is not plain from the chat: in a group, between two bots, or
    /// another bot's words in this bot's chat. `speakers` is how many bots wrote in a chat not listed yet.
    public static func namesBot(chat: Chat?, bot: String, speakers: Int) -> Bool {
        guard let chat else { return speakers > 1 }
        return chat.group != nil || chat.fromBot != nil || chat.bot != bot
    }
}

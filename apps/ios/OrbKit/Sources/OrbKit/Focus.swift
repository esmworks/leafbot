import Foundation

/// What a chat shows of a bot's turn: its final answer, its cards and its files. Tool calls, thinking and the words
/// written between them are how the bot worked, so they are folded away and open with one press. The rules match the
/// desktop's (`apps/desktop/src/focus.rs`).
public enum Focus {
    /// Which parts stay when the turn is folded. A saved turn that ended with no words after its work (stopped or
    /// failed mid-step) keeps its last words, so the chat is not left with an empty reply; a running turn does not,
    /// its step shows on the line under it.
    public static func kept(_ parts: [Part], running: Bool) -> [Bool] {
        let from = parts.lastIndex { if case .tool = $0 { true } else if case .thought = $0 { true } else { false } }.map { $0 + 1 }
        func words(_ p: Part) -> Bool {
            if case .text(let t) = p { return !t.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
            return false
        }
        var keep = parts.enumerated().map { i, p -> Bool in
            switch p {
            case .card, .file: true
            case .text: from.map { i >= $0 } ?? true
            default: false
            }
        }
        if !running, !zip(parts, keep).contains(where: { $1 && words($0) }), let last = parts.lastIndex(where: words) {
            keep[last] = true
        }
        return keep
    }

    /// Whether folding hides anything worth opening.
    public static func hides(_ parts: [Part], running: Bool) -> Bool {
        let keep = kept(parts, running: running)
        return zip(parts, keep).contains { p, k in
            guard !k else { return false }
            switch p {
            case .tool: return true
            case .thought(let t): return !t.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            case .text(let t): return !t.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            default: return false
            }
        }
    }

    /// The step a running turn is at: the last tool call while it runs, until words or a card come after it.
    public static func step(_ parts: [Part]) -> String? {
        guard let i = parts.lastIndex(where: { if case .tool = $0 { true } else { false } }),
              case .tool(let t) = parts[i], t.status == .running else { return nil }
        let answered = parts[(i + 1)...].contains {
            switch $0 {
            case .text(let x): !x.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            case .card, .file: true
            default: false
            }
        }
        if answered { return nil }
        let title = t.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return title.isEmpty ? t.name : title
    }
}

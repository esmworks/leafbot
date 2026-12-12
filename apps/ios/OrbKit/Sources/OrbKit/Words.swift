import Foundation

/// A bot's words as the phone shows them. Bots write Markdown: its inline marks (bold, italics, code, links) are drawn,
/// and its block marks, which a line of text cannot draw, become what they stand for: a heading in bold, a list's
/// marker a bullet, a fenced code block its lines as code, line breaks kept. Words that are not Markdown come back as
/// they were written.
public func shownWords(_ text: String) -> AttributedString {
    // Runs of prose and code blocks, in order; one line break goes between each two.
    var pieces: [AttributedString] = []
    var prose: [String] = []
    var code: [String]?
    func endProse() {
        if !prose.isEmpty { pieces.append(inline(prose.joined(separator: "\n"))) }
        prose = []
    }
    func endCode() {
        guard let lines = code else { return }
        var block = AttributedString(lines.joined(separator: "\n"))
        block.inlinePresentationIntent = .code
        pieces.append(block)
        code = nil
    }
    for line in text.components(separatedBy: "\n") {
        let start = line.drop { $0 == " " }
        let fence = start.hasPrefix("```") || start.hasPrefix("~~~")
        if code != nil {
            if fence { endCode() } else { code?.append(line) }
        } else if fence {
            endProse()
            code = []
        } else {
            prose.append(block(line))
        }
    }
    // A block the bot never closed is still code.
    endCode()
    endProse()
    var shown = AttributedString()
    for (i, piece) in pieces.enumerated() {
        if i > 0 { shown += AttributedString("\n") }
        shown += piece
    }
    return shown
}

/// A line's block marks as what they stand for.
private func block(_ line: String) -> String {
    let trimmed = line.drop { $0 == " " }
    let indent = String(line.prefix(line.count - trimmed.count))
    if let hashes = trimmed.firstIndex(where: { $0 != "#" }), hashes != trimmed.startIndex,
       trimmed.distance(from: trimmed.startIndex, to: hashes) <= 6, trimmed[hashes] == " " {
        let title = trimmed[hashes...].trimmingCharacters(in: .whitespaces)
        return title.isEmpty ? "" : "**\(title)**"
    }
    if trimmed.hasPrefix("- ") || trimmed.hasPrefix("* ") || trimmed.hasPrefix("+ ") {
        return indent + "• " + trimmed.dropFirst(2)
    }
    return line
}

private func inline(_ source: String) -> AttributedString {
    let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace, failurePolicy: .returnPartiallyParsedIfPossible)
    return (try? AttributedString(markdown: source, options: options)) ?? AttributedString(source)
}

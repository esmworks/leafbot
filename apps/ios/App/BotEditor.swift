import OrbKit
import SwiftUI

/// One engine a bot can be put on.
struct EngineChoice {
    let id: String
    let name: String
}

/// The figure a new bot starts as, the desktop's first.
private let firstFigure = "mascot-mint"

/// Makes a bot, or changes one: its words, face, colour, folder, engine and model, and whether it is paused or archived.
/// Only what the person changed is sent, so a field someone else changed meanwhile is not written back over.
struct BotEditor: View {
    let store: ChatStore
    let api: Api
    /// None makes a new bot.
    let bot: Bot?
    let done: (Bot) -> Void
    /// Who is editing; without it the person is taken to own the bot, and the server refuses what is not theirs.
    var me: Person?

    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var about: String
    @State private var instructions: String
    @State private var avatar: String
    /// Whether the drawn shapes are shown to pick from, rather than the figures.
    @State private var shapesShown: Bool
    @State private var color: String
    @State private var group: String
    @State private var engine: String
    @State private var model: String
    @State private var effort: String
    @State private var paused: Bool
    @State private var archived: Bool
    @State private var agents: [AgentInfo] = []
    /// The bot once it is made: when what follows making it fails, the next Save changes this bot instead of making a
    /// second one.
    @State private var made: Bot?
    @State private var busy = false
    @State private var problem: String?

    init(store: ChatStore, api: Api, bot: Bot?, me: Person? = nil, done: @escaping (Bot) -> Void) {
        self.store = store
        self.api = api
        self.bot = bot
        self.me = me
        self.done = done
        _name = State(initialValue: bot?.name ?? "")
        _about = State(initialValue: bot?.description ?? "")
        _instructions = State(initialValue: bot?.instructions ?? "")
        // A new bot starts as the first figure, in its colour, as on the desktop.
        _avatar = State(initialValue: bot?.avatar ?? (bot == nil ? "object:\(firstFigure)" : ""))
        _shapesShown = State(initialValue: bot?.avatar.map { $0.hasPrefix("object:") && mascot(String($0.dropFirst("object:".count))) == nil } ?? false)
        _color = State(initialValue: bot?.color ?? (bot == nil ? mascot(firstFigure)?.color ?? botColors[0] : ""))
        _group = State(initialValue: bot?.group ?? "")
        // A new bot starts on the server's default engine, which is written as none.
        _engine = State(initialValue: bot.map { $0.engine ?? "claude" } ?? "")
        _model = State(initialValue: bot?.model ?? "")
        _effort = State(initialValue: bot?.effort ?? "")
        _paused = State(initialValue: bot?.paused ?? false)
        _archived = State(initialValue: bot?.archived ?? false)
    }

    /// The bot as the server has it now, once it exists.
    var current: Bot? { made ?? bot }

    var isOwner: Bool {
        guard let current, let owner = current.owner, let me else { return true }
        return owner == me.id
    }

    /// A folder or a team space the bot is in; only a person's own folders can be chosen here.
    var folders: [OrbKit.Group] { store.groups.filter { $0.kind == nil } }
    var inSpace: OrbKit.Group? { store.groups.first { $0.id == group && $0.kind != nil } }

    /// A bot whose instructions come from a document is changed there, not here.
    var linked: Bool { current?.instructionsDoc != nil }

    /// The engine whose models the picker lists: none for codezal, whose model is written with its provider, and
    /// none for a script.
    var listed: String? {
        switch engine {
        case "codezal", "script": nil
        case "": "claude"
        default: engine
        }
    }

    var instructionsFooter: String? {
        if linked { return String(localized: "They come from the instructions document under Advanced settings; remove it there to write them here.") }
        if current == nil { return String(localized: "After you create it, the bot introduces itself and asks what you want it for, then sets itself up from your answers.") }
        return nil
    }

    var body: some View {
        Page(title: current == nil ? String(localized: "New bot") : String(localized: "Edit bot")) {
            PageSection {
                TextRow(title: String(localized: "Name"), text: $name)
                RowDivider()
                TextRow(title: String(localized: "Short description"), text: $about)
            }
            PageSection(
                title: String(localized: "Instructions"),
                footer: instructionsFooter
            ) {
                TextBlock(title: String(localized: "Write how the bot should behave and what to pay attention to."), text: $instructions, disabled: linked)
            }
            PageSection {
                Picker(String(localized: "Avatar"), selection: $shapesShown) {
                    Text("Avatar").tag(false)
                    Text("Shape").tag(true)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .padding(12)
                faceGrid(shapesShown ? faces.map(\.id) : mascots.map(\.id))
                // A figure keeps its own colour, so the colours are offered with the shapes only.
                if shapesShown {
                    RowDivider()
                    swatches.padding(.vertical, 6)
                }
            }
            if isOwner, !folders.isEmpty || inSpace != nil {
                PageSection {
                    if let space = inSpace {
                        PageRow(label: String(localized: "Folder"), value: space.name)
                    } else {
                        MenuRow(label: String(localized: "Folder"), value: folders.first { $0.id == group }?.name ?? String(localized: "None")) {
                            MenuChoice(title: String(localized: "None"), picked: group.isEmpty) { group = "" }
                            ForEach(folders, id: \.id) { folder in
                                MenuChoice(title: folder.name, picked: group == folder.id) { group = folder.id }
                            }
                        }
                    }
                }
            }
            PageSection(title: String(localized: "Connection"), footer: hint) {
                MenuRow(label: String(localized: "Connection"), value: engineName(engine)) {
                    ForEach(engines, id: \.id) { choice in
                        MenuChoice(title: choice.name, picked: engine == choice.id) { pick(choice.id) }
                    }
                }
                if let listed {
                    RowDivider()
                    ModelPicker(api: api, engine: listed, model: $model, effort: $effort)
                } else if engine == "codezal" {
                    RowDivider()
                    TextRow(title: String(localized: "Model"), text: $model, capitalization: .never)
                    RowDivider()
                    PageRow(label: String(localized: "With its provider: openrouter/moonshotai/kimi-k2"))
                }
            }
            if current != nil {
                PageSection(footer: String(localized: "Its current work stopped and its routines are skipped; what you write starts again when you resume it.")) {
                    ToggleRow(label: String(localized: "Paused"), isOn: $paused)
                    if isOwner {
                        RowDivider()
                        ToggleRow(label: String(localized: "Archived"), isOn: $archived)
                    }
                }
            }
            if let problem { ProblemLine(text: problem) }
        }
        .navigationBarBackButtonHidden(true)
        .interactiveDismissDisabled(changed)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            ToolbarItem(placement: .confirmationAction) {
                Button("Save") { save() }.disabled(!ready || busy)
            }
        }
        .task { agents = (try? await api.agents()) ?? [] }
    }

    /// The face picked now: a retired figure shows as the one that took its place.
    var picked: String? {
        let own = avatar.trimmingCharacters(in: .whitespacesAndNewlines)
        guard own.hasPrefix("object:") else { return nil }
        let id = String(own.dropFirst("object:".count))
        return mascot(id)?.id ?? id
    }

    /// The colour the drawn shapes are shown in.
    var shapeColor: String { color.isEmpty ? botHex(id: current?.id ?? "", color: nil) : color }

    /// Faces to pick from: a figure shows its picture, a drawn shape its outline in the bot's colour.
    func faceGrid(_ ids: [String]) -> some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 50, maximum: 64), spacing: 6)], spacing: 6) {
            ForEach(ids, id: \.self) { id in
                let on = picked == id
                Button { choose(id) } label: {
                    Group {
                        if let figure = mascotPicture(id) {
                            Image(uiImage: figure).resizable().scaledToFit()
                        } else if let face = faces.first(where: { $0.id == id }) {
                            FaceView(face: face, color: Color(hex: shapeColor))
                        }
                    }
                    .frame(width: 42, height: 42)
                    .frame(maxWidth: .infinity, minHeight: 52)
                    .background(on ? Palette.accent : .clear, in: RoundedRectangle(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(on ? Palette.outline : .clear, lineWidth: 2))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text("Shape: \(id)"))
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 12)
    }

    /// A figure brings its colour, saved with the bot for an app that draws its colour without knowing the figure; a
    /// drawn shape keeps the colour the bot has.
    func choose(_ id: String) {
        avatar = "object:\(id)"
        if let figure = mascot(id) { color = figure.color }
    }

    var swatches: some View {
        let chosen = color.isEmpty ? botHex(id: current?.id ?? "", color: nil) : color
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 12) {
                ForEach(botColors, id: \.self) { hex in
                    Button { color = hex } label: {
                        Circle().fill(Color(hex: hex)).frame(width: 36, height: 36)
                            .overlay { if hex.lowercased() == chosen.lowercased() { Image(systemName: "checkmark").font(.system(size: 15, weight: .bold)).foregroundStyle(.white) } }
                            .frame(width: 44, height: 44)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text(verbatim: hex))
                    .accessibilityAddTraits(hex.lowercased() == chosen.lowercased() ? .isSelected : [])
                }
            }
            .padding(.horizontal, 12)
        }
    }

    // MARK: Engines

    /// What the server offers: Claude and Codex always, the other coding agents when they are installed, the server's
    /// default for a new bot, and the engine the bot has already when it is none of these.
    var engines: [EngineChoice] {
        var list: [EngineChoice] = []
        if current == nil { list.append(EngineChoice(id: "", name: String(localized: "Default"))) }
        list.append(EngineChoice(id: "claude", name: "Claude"))
        list.append(EngineChoice(id: "codex", name: "Codex"))
        // Another agent runs commands as the server's user, so only the bot's owner puts a bot on one.
        if isOwner { list += agents.filter(\.installed).map { EngineChoice(id: $0.id, name: $0.name) } }
        if !engine.isEmpty, !list.contains(where: { $0.id == engine }) { list.append(EngineChoice(id: engine, name: engineName(engine))) }
        return list
    }

    func engineName(_ id: String) -> String {
        switch id {
        case "": String(localized: "Default")
        case "claude": "Claude"
        case "codex": "Codex"
        case "codezal": "Codezal"
        case "script": String(localized: "Script")
        default: agents.first { $0.id == id }?.name ?? id
        }
    }

    var hint: String {
        switch engine {
        case "": String(localized: "The connection this server uses by default: Claude, through the Claude login in Settings → Providers.")
        case "claude": String(localized: "Uses the Claude login in Settings → Providers.")
        case "codex": String(localized: "Uses the Codex login on the server, through Settings → Providers.")
        case "codezal": String(localized: "Runs on a provider's API key from Settings → Providers; write the model with its provider.")
        case "script": String(localized: "A scripted bot for trying the app; it writes back what it is sent.")
        default: String(localized: "A coding agent installed on the server, with its own login there.")
        }
    }

    /// Another engine lists other models, so the model and effort written for the old one go.
    func pick(_ id: String) {
        guard id != engine else { return }
        engine = id
        model = ""
        effort = ""
    }

    // MARK: Saving

    var trimmedName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// What is sent: only the fields that differ from the bot as it is.
    var change: UpdateBot {
        var c = UpdateBot()
        guard let was = current else { return c }
        if trimmedName != was.name { c.name = trimmedName }
        if about != (was.description ?? "") { c.description = about }
        if !linked, instructions != (was.instructions ?? "") { c.instructions = instructions }
        if avatar != (was.avatar ?? ""), !avatar.isEmpty { c.avatar = avatar }
        if color.lowercased() != (was.color ?? "").lowercased(), !color.isEmpty { c.color = color }
        if isOwner, group != (was.group ?? "") { c.group = group }
        let engineChanged = engine != (was.engine ?? "claude")
        if engineChanged { c.engine = engine.isEmpty ? "claude" : engine }
        // The server wants the model along with a new engine, even an empty one.
        if engineChanged || model != (was.model ?? "") { c.model = model }
        if effort != (was.effort ?? "") { c.effort = effort }
        if paused != (was.paused ?? false) { c.paused = paused }
        if isOwner, archived != (was.archived ?? false) { c.archived = archived }
        return c
    }

    var changed: Bool {
        current == nil ? !(trimmedName.isEmpty && about.isEmpty && instructions.isEmpty) : change != UpdateBot()
    }

    var ready: Bool { !trimmedName.isEmpty && (current == nil || change != UpdateBot()) }

    func save() {
        busy = true
        problem = nil
        Task {
            defer { busy = false }
            do {
                if let existing = current {
                    let saved = try await api.updateBot(existing.id, change)
                    finish(saved)
                } else {
                    try await create()
                }
            } catch {
                problem = error.localizedDescription
            }
        }
    }

    func create() async throws {
        let text = instructions.trimmingCharacters(in: .whitespacesAndNewlines)
        let new = CreateBot(
            name: trimmedName,
            group: group.isEmpty ? nil : group,
            avatar: avatar.isEmpty ? nil : avatar,
            color: color.isEmpty ? nil : color,
            description: about.isEmpty ? nil : about,
            instructions: text.isEmpty ? nil : instructions,
            model: model.isEmpty ? nil : model,
            engine: engine.isEmpty ? nil : engine,
            // Without instructions the bot sets itself up by asking what it is for.
            setUp: text.isEmpty ? true : nil
        )
        let created = try await api.createBot(new)
        made = created.bot
        // The server's default engine now has its name, so a later Save does not read it as a change.
        engine = created.bot.engine ?? "claude"
        // A new bot takes neither an effort nor a pause, so these go right after.
        let after = UpdateBot(effort: effort.isEmpty ? nil : effort, paused: paused ? true : nil)
        guard after != UpdateBot() else { return finish(created.bot) }
        do {
            finish(try await api.updateBot(created.bot.id, after))
        } catch {
            problem = String(localized: "The bot was made, but some of its settings could not be saved: \(error.localizedDescription)")
        }
    }

    func finish(_ saved: Bot) {
        made = saved
        done(saved)
        dismiss()
    }
}

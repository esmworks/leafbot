import OrbKit
import SwiftUI

/// The skills store: what bots proposed, which wait for the person's answer, and the catalog's skills to add to a bot.
struct SkillsView: View {
    let store: ChatStore
    let api: Api
    let me: Person
    let suggestions: [SkillSuggestion]
    /// Reads the proposals again; they change when one is answered.
    let reload: () async -> Void
    @State private var catalog: Catalog?
    /// The names of the skills each bot has, by bot, as last read.
    @State private var have: [String: Set<String>] = [:]
    @State private var problem: String?
    @State private var note: String?
    @State private var editing: SkillSuggestion?
    @State private var busy: String?
    @Environment(\.dismiss) private var dismiss

    /// The person's own bots, which they may give skills to.
    var bots: [Bot] {
        store.bots.filter { $0.archived != true && ($0.owner ?? me.id) == me.id }
    }

    func botName(_ id: String) -> String {
        store.bots.first { $0.id == id }?.name ?? String(localized: "Bot")
    }

    var body: some View {
        NavigationStack {
            List {
                if let problem {
                    Text(problem).font(.footnote).foregroundStyle(.red)
                }
                if let note {
                    Text(note).font(.footnote).foregroundStyle(.secondary)
                }
                if !suggestions.isEmpty {
                    Section {
                        ForEach(suggestions, id: \.id) { s in proposal(s) }
                    } header: {
                        Text("Skills your bots proposed")
                    } footer: {
                        Text("Nothing is written to the bot's folder until you accept. You can change the text before accepting.")
                    }
                }
                if let catalog {
                    ForEach(catalog.skillGroups ?? [], id: \.key) { group in
                        Section(group.name) {
                            ForEach(group.items, id: \.self) { name in
                                if let skill = catalog.skills?.first(where: { $0.name == name }) { catalogRow(skill) }
                            }
                        }
                    }
                } else if problem == nil {
                    Section { ProgressView() }
                }
            }
            .navigationTitle("Skills")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
            .task { await load() }
            .sheet(item: $editing) { s in
                SuggestionEditor(suggestion: s, botName: botName(s.bot)) { edit in
                    _ = try await api.acceptSkillSuggestion(s.id, edit)
                    await reload()
                    await readSkills(of: s.bot)
                    note = String(localized: "Skill \(edit.name ?? s.name) was added to bot \(botName(s.bot))")
                }
            }
        }
    }

    /// A skill a bot proposed, with all of its text.
    func proposal(_ s: SkillSuggestion) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("\(botName(s.bot)) suggests").font(.caption).foregroundStyle(.secondary)
            Text(s.name).font(.headline)
            Text(s.description).font(.subheadline).foregroundStyle(.secondary)
            Text(s.body).font(.callout).textSelection(.enabled)
            HStack {
                Button("Dismiss", role: .destructive) { run(s.id) { try await api.dismissSkillSuggestion(s.id) } }
                Spacer()
                Button("Edit") { editing = s }
                Button("Accept") {
                    run(s.id) {
                        _ = try await api.acceptSkillSuggestion(s.id)
                        await readSkills(of: s.bot)
                        note = String(localized: "Skill \(s.name) was added to bot \(botName(s.bot))")
                    }
                }
                .buttonStyle(.borderedProminent)
            }
            .buttonStyle(.bordered)
            .disabled(busy == s.id)
        }
        .padding(.vertical, 4)
    }

    /// A catalog skill and the menu of bots to add it to; a bot that has it says so instead of taking it again.
    func catalogRow(_ skill: CatalogSkill) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(skill.title).font(.headline)
            Text(skill.description).font(.subheadline).foregroundStyle(.secondary)
            if bots.isEmpty {
                Text("Add a bot first.").font(.footnote).foregroundStyle(.secondary)
            } else {
                Menu {
                    ForEach(bots, id: \.id) { bot in
                        let has = have[bot.id]?.contains(skill.name) == true
                        Button(has ? String(localized: "\(bot.name) · already has it") : bot.name) { give(skill, to: bot) }
                            .disabled(has || have[bot.id] == nil)
                    }
                } label: {
                    Label("Add to bot", systemImage: "plus")
                }
                .disabled(busy == skill.name)
            }
        }
        .padding(.vertical, 4)
    }

    func load() async {
        do {
            catalog = try await api.catalog()
            problem = nil
        } catch {
            problem = error.localizedDescription
        }
        for bot in bots { await readSkills(of: bot.id) }
    }

    func readSkills(of bot: String) async {
        if let list = try? await api.skills(bot: bot) { have[bot] = Set(list.map(\.name)) }
    }

    func give(_ skill: CatalogSkill, to bot: Bot) {
        run(skill.name) {
            _ = try await api.putSkill(bot: bot.id, name: skill.name, description: skill.description, body: skill.body)
            await readSkills(of: bot.id)
            note = String(localized: "Skill \(skill.title) was added to bot \(bot.name)")
        }
    }

    /// Runs a change; a refusal is shown as the line at the top.
    func run(_ key: String, _ work: @escaping () async throws -> Void) {
        busy = key
        Task {
            do {
                try await work()
                problem = nil
            } catch {
                problem = error.localizedDescription
            }
            busy = nil
        }
    }
}

extension SkillSuggestion: @retroactive Identifiable {}

/// A proposal's name, description and body, to change before it is accepted.
struct SuggestionEditor: View {
    let suggestion: SkillSuggestion
    let botName: String
    /// Accepts it with these changes; a refusal (a name the bot has) is thrown and shown here.
    let accept: (AcceptSkillSuggestion) async throws -> Void
    @State private var name: String
    @State private var description: String
    @State private var text: String
    @State private var problem: String?
    @State private var busy = false
    @Environment(\.dismiss) private var dismiss

    init(suggestion: SkillSuggestion, botName: String, accept: @escaping (AcceptSkillSuggestion) async throws -> Void) {
        self.suggestion = suggestion
        self.botName = botName
        self.accept = accept
        _name = State(initialValue: suggestion.name)
        _description = State(initialValue: suggestion.description)
        _text = State(initialValue: suggestion.body)
    }

    var ready: Bool {
        !name.trimmingCharacters(in: .whitespaces).isEmpty
            && !description.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        NavigationStack {
            Form {
                if let problem {
                    Section { Text(problem).foregroundStyle(.red) }
                }
                Section {
                    TextField("weekly-report", text: $name)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                } header: {
                    Text("Name")
                } footer: {
                    Text("Lowercase letters, digits and hyphens.")
                }
                Section("When to use it") {
                    TextField("When a weekly report is asked for", text: $description, axis: .vertical)
                }
                Section("How to do it") {
                    TextEditor(text: $text).frame(minHeight: 220)
                }
            }
            .navigationTitle("Skill for \(botName)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save and add") { save() }.disabled(!ready || busy)
                }
            }
        }
    }

    func save() {
        busy = true
        let edit = AcceptSkillSuggestion(
            name: name.trimmingCharacters(in: .whitespaces),
            description: description.trimmingCharacters(in: .whitespacesAndNewlines),
            body: text.trimmingCharacters(in: .whitespacesAndNewlines)
        )
        Task {
            do {
                try await accept(edit)
                dismiss()
            } catch {
                problem = error.localizedDescription
                busy = false
            }
        }
    }
}

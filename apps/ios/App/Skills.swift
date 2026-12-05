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
        store.bots.first { $0.id == id }?.name ?? "Bot"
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
                        Text("Botların önerdiği beceriler")
                    } footer: {
                        Text("Sen kabul edene kadar botun klasörüne hiçbir şey yazılmaz. Kabul etmeden önce metni değiştirebilirsin.")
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
            .navigationTitle("Beceriler")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Bitti") { dismiss() } }
            }
            .task { await load() }
            .sheet(item: $editing) { s in
                SuggestionEditor(suggestion: s, botName: botName(s.bot)) { edit in
                    _ = try await api.acceptSkillSuggestion(s.id, edit)
                    await reload()
                    await readSkills(of: s.bot)
                    note = "\(edit.name ?? s.name) becerisi \(botName(s.bot)) botuna eklendi"
                }
            }
        }
    }

    /// A skill a bot proposed, with all of its text.
    func proposal(_ s: SkillSuggestion) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("\(botName(s.bot)) öneriyor").font(.caption).foregroundStyle(.secondary)
            Text(s.name).font(.headline)
            Text(s.description).font(.subheadline).foregroundStyle(.secondary)
            Text(s.body).font(.callout).textSelection(.enabled)
            HStack {
                Button("Yoksay", role: .destructive) { run(s.id) { try await api.dismissSkillSuggestion(s.id) } }
                Spacer()
                Button("Düzenle") { editing = s }
                Button("Kabul et") {
                    run(s.id) {
                        _ = try await api.acceptSkillSuggestion(s.id)
                        await readSkills(of: s.bot)
                        note = "\(s.name) becerisi \(botName(s.bot)) botuna eklendi"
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
                Text("Önce bir bot ekle.").font(.footnote).foregroundStyle(.secondary)
            } else {
                Menu {
                    ForEach(bots, id: \.id) { bot in
                        let has = have[bot.id]?.contains(skill.name) == true
                        Button(has ? "\(bot.name) · zaten var" : bot.name) { give(skill, to: bot) }
                            .disabled(has || have[bot.id] == nil)
                    }
                } label: {
                    Label("Bota ekle", systemImage: "plus")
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
            note = "\(skill.title) becerisi \(bot.name) botuna eklendi"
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
                    TextField("haftalik-rapor", text: $name)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                } header: {
                    Text("Ad")
                } footer: {
                    Text("Küçük harf, rakam ve tire.")
                }
                Section("Ne zaman kullanılır") {
                    TextField("Haftalık rapor istendiğinde", text: $description, axis: .vertical)
                }
                Section("Nasıl yapılır") {
                    TextEditor(text: $text).frame(minHeight: 220)
                }
            }
            .navigationTitle("\(botName) için beceri")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Vazgeç") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Kaydet ve ekle") { save() }.disabled(!ready || busy)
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

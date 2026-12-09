import OrbKit
import SwiftUI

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

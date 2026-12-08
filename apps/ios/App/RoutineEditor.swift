import OrbKit
import SwiftUI

/// Makes a routine of a bot, or changes one: its name, what it does, when it runs and whether it is on; and for a
/// routine that exists, its last runs, running it now and deleting it. Steps and triggers are written on the desktop;
/// they are shown here and left as they are when the routine is saved.
struct RoutineEditor: View {
    let store: ChatStore
    let api: Api
    /// The bot the routine belongs to.
    let bot: String
    /// None makes a new routine.
    let routine: Routine?
    let openChat: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var prompt: String
    @State private var enabled: Bool
    @State private var draft: ScheduleDraft
    @State private var runs: [RoutineRun]?
    @State private var runsProblem: String?
    @State private var busy = false
    @State private var problem: String?
    @State private var note: String?
    @State private var asking = false

    init(store: ChatStore, api: Api, bot: String, routine: Routine?, openChat: @escaping (String) -> Void) {
        self.store = store
        self.api = api
        self.bot = bot
        self.routine = routine
        self.openChat = openChat
        _name = State(initialValue: routine?.name ?? "")
        _prompt = State(initialValue: routine?.prompt ?? "")
        // A new routine starts on, as the desktop's does.
        _enabled = State(initialValue: routine?.enabled ?? true)
        _draft = State(initialValue: routine.map { ScheduleDraft($0.schedule) } ?? ScheduleDraft())
    }

    /// The time zone the schedule is read in: the routine's own, the phone's for a new one.
    var zone: String { routine?.timezone ?? TimeZone.current.identifier }
    var trimmedName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    var trimmedPrompt: String { prompt.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// Only what differs from the saved routine is sent. A schedule this app cannot write is never sent.
    var change: EditRoutine {
        var c = EditRoutine()
        guard let routine else { return c }
        if trimmedName != routine.name { c.name = trimmedName }
        if trimmedPrompt != routine.prompt { c.prompt = trimmedPrompt }
        if enabled != routine.enabled { c.enabled = enabled }
        if draft != ScheduleDraft(routine.schedule), let schedule = draft.schedule { c.schedule = schedule }
        return c
    }

    var changed: Bool {
        routine == nil ? !(trimmedName.isEmpty && trimmedPrompt.isEmpty) : change != EditRoutine()
    }

    var ready: Bool {
        !trimmedName.isEmpty && !trimmedPrompt.isEmpty && draft.problem == nil && (routine == nil || change != EditRoutine())
    }

    var body: some View {
        Page(title: routine == nil ? String(localized: "New routine") : String(localized: "Edit routine")) {
            PageSection {
                TextRow(title: String(localized: "Name"), text: $name)
                RowDivider()
                ToggleRow(label: String(localized: "On"), isOn: $enabled)
            }
            PageSection(title: String(localized: "What should it do?"), footer: String(localized: "Each time the routine runs, the bot does this first.")) {
                TextBlock(title: String(localized: "Summarize the day's calendar and important emails"), text: $prompt)
            }
            PageSection(title: String(localized: "When"), footer: String(localized: "Times follow the \(zone) time zone.")) {
                RoutineSchedule(draft: $draft)
            }
            if let problem = draft.problem { ProblemLine(text: problem) }
            if let routine {
                stepsSection(routine)
                triggersSection(routine)
                runsSection(routine)
            }
            if let problem { ProblemLine(text: problem) }
            if let note { Text(note).font(.system(size: 15)).foregroundStyle(Palette.mutedText).padding(.horizontal, 16) }
            if let routine {
                PageSection {
                    PageRow(label: String(localized: "Delete routine"), symbol: "trash", destructive: true) { asking = true }
                }
                .disabled(busy)
                .confirmationDialog(String(localized: "Delete routine"), isPresented: $asking, titleVisibility: .visible) {
                    Button("Delete", role: .destructive) { delete(routine) }
                    Button("Cancel", role: .cancel) {}
                } message: {
                    Text("Delete the routine \"\(routine.name)\"? Its chat stays.")
                }
            }
        }
        .navigationBarBackButtonHidden(true)
        .interactiveDismissDisabled(changed)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            ToolbarItem(placement: .confirmationAction) {
                Button("Save") { save() }.disabled(!ready || busy)
            }
        }
        .task { await loadRuns() }
    }

    // MARK: Read-only parts

    @ViewBuilder
    func stepsSection(_ routine: Routine) -> some View {
        if let steps = routine.steps, !steps.isEmpty {
            PageSection(title: String(localized: "Steps"), footer: String(localized: "Steps are written on the desktop; saving here leaves them as they are.")) {
                ForEach(Array(steps.enumerated()), id: \.element.id) { i, step in
                    if i > 0 { RowDivider() }
                    PageRow(label: String(localized: "Step \(i + 1): \(title(of: step))"), detail: summary(of: step))
                }
            }
        }
    }

    @ViewBuilder
    func triggersSection(_ routine: Routine) -> some View {
        let lines = triggers(of: routine)
        if !lines.isEmpty {
            PageSection(title: String(localized: "Triggers and settings"), footer: String(localized: "Triggers are set on the desktop; saving here leaves them as they are.")) {
                ForEach(Array(lines.enumerated()), id: \.offset) { i, line in
                    if i > 0 { RowDivider() }
                    PageRow(label: line)
                }
            }
        }
    }

    func triggers(of routine: Routine) -> [String] {
        var lines: [String] = []
        guard let s = routine.settings else { return lines }
        if s.email != nil { lines.append(String(localized: "Run for each new email")) }
        if s.table != nil { lines.append(String(localized: "Run for each row you add or change")) }
        if s.slack != nil { lines.append(String(localized: "Run for each message in a Slack channel")) }
        if s.calendar != nil { lines.append(String(localized: "Run around a calendar event")) }
        if s.onStartup == true { lines.append(String(localized: "Also run when the server starts")) }
        if let day = s.endsOn, !day.isEmpty { lines.append(String(localized: "Last day: \(day)")) }
        if routine.webhook != nil { lines.append(String(localized: "Webhook")) }
        return lines
    }

    func title(of step: RoutineStep) -> String {
        switch step.kind {
        case .agent: String(localized: "Bot step")
        case .notify: String(localized: "Notification")
        case .fetch: String(localized: "Fetch")
        case .extract: String(localized: "Extract")
        case .wait: String(localized: "Wait")
        case .approval: String(localized: "Approval")
        case .command: String(localized: "Command")
        case .unknown(let kind): kind
        }
    }

    /// The line that says what a step does, or none when it has nothing written.
    func summary(of step: RoutineStep) -> String? {
        let text: String? = switch step.kind {
        case .agent: step.prompt
        case .notify: step.text
        case .fetch: step.url
        case .extract: step.fields
        case .wait: step.minutes.map { String(localized: "\(Int($0)) minutes") }
        case .approval: step.question
        case .command: step.command
        case .unknown: nil
        }
        let line = text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return line.isEmpty ? String(localized: "Nothing written yet") : line
    }

    // MARK: Runs

    @ViewBuilder
    func runsSection(_ routine: Routine) -> some View {
        PageSection(title: String(localized: "Latest runs")) {
            PageRow(label: String(localized: "Run now"), symbol: "play") { runNow(routine) }.disabled(busy)
            if let runsProblem {
                RowDivider()
                PageRow(label: runsProblem)
            } else if let runs {
                if runs.isEmpty {
                    RowDivider()
                    PageRow(label: String(localized: "Has not run yet."))
                }
                ForEach(runs, id: \.id) { run in
                    RowDivider()
                    PageRow(label: status(of: run), value: started(run), detail: detail(of: run), symbol: symbol(of: run)) {
                        openChat(run.chat ?? routine.chat)
                    }
                }
            }
        }
    }

    func status(of run: RoutineRun) -> String {
        switch run.status {
        case .running: String(localized: "Running")
        case .done: String(localized: "Done")
        case .failed: String(localized: "Failed")
        case .stopped: String(localized: "Stopped")
        case .waiting: String(localized: "Waiting")
        case .skipped: String(localized: "Skipped")
        case .unknown: String(localized: "Unknown")
        }
    }

    func symbol(of run: RoutineRun) -> String {
        switch run.status {
        case .done: "checkmark.circle"
        case .failed: "exclamationmark.circle"
        case .stopped, .skipped: "minus.circle"
        case .running, .waiting: "clock"
        case .unknown: "questionmark.circle"
        }
    }

    /// Why a run failed or was skipped.
    func detail(of run: RoutineRun) -> String? {
        guard run.status == .failed || run.status == .skipped else { return nil }
        return run.reason
    }

    func started(_ run: RoutineRun) -> String {
        Date(timeIntervalSince1970: Double(run.startedAt) / 1000).formatted(date: .abbreviated, time: .shortened)
    }

    func loadRuns() async {
        guard let routine else { return }
        do {
            runs = try await api.routineRuns(routine.id)
            runsProblem = nil
        } catch {
            runsProblem = error.localizedDescription
        }
    }

    // MARK: Actions

    func save() {
        busy = true
        problem = nil
        note = nil
        Task {
            defer { busy = false }
            do {
                if let routine {
                    _ = try await api.editRoutine(routine.id, change)
                } else if let schedule = draft.schedule {
                    _ = try await api.newRoutine(
                        bot: bot,
                        NewRoutine(name: trimmedName, prompt: trimmedPrompt, schedule: schedule, timezone: zone, enabled: enabled)
                    )
                }
                dismiss()
            } catch {
                problem = error.localizedDescription
            }
        }
    }

    func delete(_ routine: Routine) {
        busy = true
        problem = nil
        Task {
            defer { busy = false }
            do {
                try await api.deleteRoutine(routine.id)
                dismiss()
            } catch {
                problem = error.localizedDescription
            }
        }
    }

    /// Starts a run of the routine as it is saved; its answer arrives in the routine's chat.
    func runNow(_ routine: Routine) {
        busy = true
        problem = nil
        note = nil
        Task {
            defer { busy = false }
            do {
                try await api.runRoutine(routine.id)
                note = changed ? String(localized: "Started with the routine as it was saved.") : String(localized: "Started.")
                await loadRuns()
            } catch {
                problem = error.localizedDescription
            }
        }
    }
}

import Foundation
import Testing
@testable import OrbKit

struct MarksTests {
    func marked(_ id: String, _ event: ChatEvent?, author: Author = .system(AuthorSystem())) -> ChatMessage {
        ChatMessage(id: id, chat: "c", author: author, parts: [.text(PartText(text: "words"))], createdAt: 1, status: .done, event: event)
    }

    func run(_ id: String, _ run: String) -> ChatMessage {
        marked(id, .routineRun(ChatEventRoutineRun(routine: "r", run: run, name: "Kontrol")))
    }

    func bot(_ id: String) -> ChatMessage {
        marked(id, nil, author: .bot(AuthorBot(id: "b", name: "Bot")))
    }

    func between(_ id: String, chat: String, sent: Bool) -> ChatMessage {
        marked(id, .botMessage(ChatEventBotMessage(bot: "other", chat: chat, sent: sent)))
    }

    @Test func aRunDrawsOneLineForAllItsStepsAndAnUnknownEventNone() {
        var shown: Set<String> = []
        #expect(Marks.draws(run("m1", "run-1"), shown: &shown))
        #expect(!Marks.draws(run("m2", "run-1"), shown: &shown), "a later step of the same run")
        #expect(Marks.draws(run("m3", "run-2"), shown: &shown), "the next run")
        #expect(!Marks.draws(marked("m4", .unknown("later")), shown: &shown))
        #expect(Marks.draws(between("m5", chat: "x", sent: true), shown: &shown))
        #expect(!Marks.draws(bot("m6"), shown: &shown), "a plain message")
        #expect(Marks.lines([run("a", "r1"), run("b", "r1"), bot("c"), between("d", chat: "x", sent: false)]) == ["a", "d"])
    }

    @Test func aRunGoesWhileATurnRunsAndNoBotHasAnsweredSince() {
        let going = [run("m1", "r1"), marked("m2", nil, author: .person(AuthorPerson(id: "p", name: "P")))]
        #expect(Marks.words(going, at: 0, live: true) == .runGoing)
        #expect(Marks.words(going, at: 0, live: false) == .runDone)
        #expect(Marks.words(going + [bot("m3")], at: 0, live: true) == .runDone)
    }

    @Test func routineChangesNameTheirChange() {
        func change(_ c: RoutineChange) -> [ChatMessage] {
            [marked("m", .routine(ChatEventRoutine(routine: "r", name: "n", change: c)))]
        }
        #expect(Marks.words(change(.created), at: 0, live: false) == .routineCreated)
        #expect(Marks.words(change(.updated), at: 0, live: false) == .routineUpdated)
        #expect(Marks.words(change(.deleted), at: 0, live: false) == .routineDeleted)
        #expect(Marks.words(change(.stopped), at: 0, live: false) == .routineStopped)
        #expect(Marks.words(change(.unknown("x")), at: 0, live: false) == .routineUpdated)
    }

    @Test func whatComesBackOverTheExchangeWeSentOverIsItsAnswer() {
        let list = [between("m1", chat: "x", sent: true), between("m2", chat: "x", sent: false), between("m3", chat: "y", sent: false)]
        #expect(Marks.words(list, at: 0, live: false) == .sentTo)
        #expect(Marks.words(list, at: 1, live: false) == .answeredBy)
        #expect(Marks.words(list, at: 2, live: false) == .cameFrom, "another exchange")
        #expect(Marks.words(list, at: 9, live: false) == nil)
        #expect(Marks.words([bot("m")], at: 0, live: false) == nil)
    }

    @Test func aBotIsNamedWhereItIsNotPlainFromTheChat() {
        #expect(!Marks.namesBot(chat: Chat(id: "c", title: "t", bot: "b"), bot: "b", speakers: 1))
        #expect(Marks.namesBot(chat: Chat(id: "c", title: "t", bot: "b"), bot: "other", speakers: 1))
        #expect(Marks.namesBot(chat: Chat(id: "c", title: "t", bot: "b", fromBot: "o"), bot: "b", speakers: 1))
        #expect(!Marks.namesBot(chat: nil, bot: "b", speakers: 1))
        #expect(Marks.namesBot(chat: nil, bot: "b", speakers: 2))
    }
}

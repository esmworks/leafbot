import Foundation
import Testing
@testable import OrbKit

/// The feed's own check that its socket is alive: URLSession answers the server's pings by itself, so the feed asks
/// for pongs, and a socket that gives none is taken for cut.
struct FeedTests {
    @Test func aSocketThatCannotAnswerAPingIsTakenForCut() async {
        // Nothing listens on port 9 here: the socket never opens, and the ping fails at once.
        let ws = URLSession.shared.webSocketTask(with: URL(string: "ws://127.0.0.1:9/api/ws")!)
        ws.resume()
        let started = ContinuousClock.now
        let answered = await Feed.pinged(ws, within: .seconds(5))
        ws.cancel(with: .goingAway, reason: nil)
        #expect(!answered)
        #expect(ContinuousClock.now - started < .seconds(5), "a ping that fails answers before the wait ends")
    }

    @Test func aPingThatGetsNoAnswerInTimeIsTakenForCut() async {
        // A socket left waiting (never resumed) neither answers nor fails: the wait decides.
        let ws = URLSession.shared.webSocketTask(with: URL(string: "ws://127.0.0.1:9/api/ws")!)
        let answered = await Feed.pinged(ws, within: .milliseconds(200))
        ws.cancel(with: .goingAway, reason: nil)
        #expect(!answered)
    }

    @Test func onceResumesOnlyOnce() async {
        let value = await withCheckedContinuation { (c: CheckedContinuation<Bool, Never>) in
            let once = Once(c)
            once.resume(true)
            once.resume(false)
        }
        #expect(value)
    }
}

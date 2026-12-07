import Foundation
import Testing
@testable import OrbKit

struct PairingTests {
    /// The link as the server's Rust side writes it (`PairCode::to_link`), percent-encoding all but `-._~`.
    @Test func theLinkInTheQrCodeReads() throws {
        let code = try #require(PairCode(link: "leafbot://pair?url=https%3A%2F%2Fbots.example.com%3A8443&code=Zm9v-YmFy_9&server=srv-1"))
        #expect(code == PairCode(url: "https://bots.example.com:8443", server: "srv-1", code: "Zm9v-YmFy_9"))
        #expect(code.link.hasPrefix("leafbot://pair?"))
        #expect(PairCode(link: code.link) == code)
        // A QR code printed before the name changed still pairs.
        #expect(PairCode(link: "openrustbot://pair?url=https%3A%2F%2Fbots.example.com%3A8443&code=Zm9v-YmFy_9&server=srv-1") == code)
        let local = PairCode(url: "http://192.168.1.5:7420", code: "abc")
        #expect(PairCode(link: local.link) == local)
    }

    @Test func otherLinksAreNotPairCodes() {
        #expect(PairCode(link: "https://bots.example.com/pair?url=x&code=y") == nil)
        #expect(PairCode(link: "openrustbot://pair?url=https%3A%2F%2Fbots.example.com") == nil)
        #expect(PairCode(link: "openrustbot://pair?url=file%3A%2F%2F%2Fetc&code=y") == nil)
        #expect(PairCode(link: "leafbotx://pair?url=https%3A%2F%2Fbots.example.com&code=y") == nil)
    }
}

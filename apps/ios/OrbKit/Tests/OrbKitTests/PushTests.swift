import Foundation
import Testing
@testable import OrbKit

/// The server's own test opens this same text (`the_phones_vector_opens`), so both sides keep to one format.
let sealedByServer = "Ac9NiNhb7Y87zku1TmaG2L-EzUM73KmvFCyUVxtmxg4i-JiQ2Dqhmkjh7WVVLMTFp1hDW2lbTVhKIP3ltJLnGe0hWtiOf14YnLkFAx8ljy527HnMTPSH"

@Test func aNoticeSealedByTheServerOpensWithThePhonesKey() {
    let opened = NoticeSeal.open(sealedByServer, key: Data(repeating: 7, count: 32))
    #expect(opened == OpenedNotice(title: "Ada", body: "Bitti: 3 dosya güncellendi", chat: "chat-1"))
}

@Test func anotherKeyOrABrokenTextOpensNothing() {
    #expect(NoticeSeal.open(sealedByServer, key: Data(repeating: 8, count: 32)) == nil)
    #expect(NoticeSeal.open("AAAA", key: Data(repeating: 7, count: 32)) == nil)
    #expect(NoticeSeal.open(String(sealedByServer.dropLast(2)), key: Data(repeating: 7, count: 32)) == nil)
}

@Test func keysAndTokensAreWrittenAsTheServerReadsThem() {
    #expect(NoticeSeal.base64url(Data([0xfb, 0xff, 0x01])) == "-_8B")
    #expect(NoticeSeal.hex(Data([0x00, 0xab, 0x10])) == "00ab10")
}

@Test func chatLinksGoBothWays() {
    let url = chatLink("c-12")!
    #expect(url.absoluteString == "openrustbot://chat/c-12")
    #expect(chat(fromLink: url) == "c-12")
    #expect(chat(fromLink: URL(string: "openrustbot://pair?url=x")!) == nil)
    #expect(chat(fromLink: URL(string: "leafbot://chat/c-12")!) == "c-12")
    #expect(chat(fromLink: URL(string: "leafbot://thread/c-12")!) == "c-12")
    #expect(chat(fromLink: URL(string: "openrustbot://thread/c-12")!) == nil)
    #expect(chat(fromLink: URL(string: "leafbot://chat/a/b")!) == nil)
    #expect(chat(fromLink: URL(string: "leafbot://pair?url=x")!) == nil)
}

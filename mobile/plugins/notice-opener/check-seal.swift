// Checks NoticeSeal against the notice the server's test seals with a fixed key and nonce
// (server/test/push-seal.test.ts), so the two agree on the form. Not part of the extension.
// Run on a Mac: cat NoticeSeal.swift check-seal.swift > /tmp/check.swift && swift /tmp/check.swift
import Foundation

let key = NoticeSeal.base64url("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8")!
let sealed = "AaChoqOkpaanqKmqq506CA9_6VLep_rm8StYovxKjg114NorArxjR-8TwlVpswyDTt0ALtJnlN4ok8DUUZXsnq07mJY"
let other = Data(repeating: 7, count: 32)

guard let words = NoticeSeal.open(sealed, keys: [other, key]) else { fatalError("the right key did not open it") }
precondition(words.title == "Paşa" && words.body == "Termin maili hazır", "wrong words: \(words)")
precondition(NoticeSeal.open(sealed, keys: [other]) == nil, "a wrong key opened it")
var broken = sealed
broken.removeLast()
broken += sealed.hasSuffix("A") ? "B" : "A"
precondition(NoticeSeal.open(broken, keys: [key]) == nil, "a changed notice opened")
print("ok")

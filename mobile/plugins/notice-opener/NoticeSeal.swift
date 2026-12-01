import CryptoKit
import Foundation

/// Opens a notice the server sealed for this phone (server/src/services/push-seal.ts): AES-256-GCM
/// with one of the keys the app made, one per server. The sealed text is base64url of one version
/// byte (1, also the additional data), a 12-byte nonce, the ciphertext and the 16-byte tag; inside
/// is the JSON `{"t": title, "b": body}`. A notice no key opens is left as the account service wrote it.
enum NoticeSeal {
  private struct Words: Decodable {
    let t: String
    let b: String
  }

  static func open(_ sealed: String, keys: [Data]) -> (title: String, body: String)? {
    guard let raw = base64url(sealed), raw.count > 1 + 12 + 16 else { return nil }
    let bytes = [UInt8](raw)
    guard bytes[0] == 1 else { return nil }
    let version = Data(bytes[0..<1])
    guard
      let nonce = try? AES.GCM.Nonce(data: Data(bytes[1..<13])),
      let box = try? AES.GCM.SealedBox(
        nonce: nonce,
        ciphertext: Data(bytes[13..<(bytes.count - 16)]),
        tag: Data(bytes[(bytes.count - 16)...])
      )
    else { return nil }
    // A notice does not say which server sent it: each key is tried, and only the right one opens it.
    for key in keys where key.count == 32 {
      guard
        let plain = try? AES.GCM.open(box, using: SymmetricKey(data: key), authenticating: version),
        let words = try? JSONDecoder().decode(Words.self, from: plain)
      else { continue }
      return (words.t, words.b)
    }
    return nil
  }

  static func base64url(_ text: String) -> Data? {
    var b64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    while b64.count % 4 != 0 { b64 += "=" }
    return Data(base64Encoded: b64)
  }
}

import OrbKit
import SwiftUI

/// The app's side of sharing to OpenRustBot from another app: it tells the share extension which bots the open server
/// has, and sends the shares the extension could not send itself.
@MainActor
enum Shares {
    private static var sending = false

    /// Puts the open server's bots, each with its chat with the latest words, where the extension reads them.
    static func publish(server: SavedServer, store: ChatStore, latestChat: (String) -> String?) {
        let bots = store.bots
            .filter { $0.archived != true }
            .compactMap { bot -> (ShareDirectory.Bot, Int64)? in
                guard let chat = latestChat(bot.id) else { return nil }
                return (ShareDirectory.Bot(id: bot.id, name: bot.name, color: bot.color, chat: chat), store.latest[chat]?.createdAt ?? 0)
            }
            .sorted { $0.1 > $1.1 }
            .map(\.0)
        ShareDirectory(server: server.id, serverName: server.name, bots: bots).save()
        ShareKey.save(server: server.id, credentials: server.credentials)
    }

    /// Sends the shares waiting for this server, one after another. One that fails stays for the next time the app
    /// comes to the screen; its nonce keeps a copy that did reach the server from being sent again.
    static func send(server: SavedServer, api: Api) async {
        guard !sending else { return }
        sending = true
        defer { sending = false }
        for share in ShareQueue.waiting(server: server.id) {
            do {
                try await ShareQueue.send(share, with: api)
                ShareQueue.remove(share.id)
            } catch {
                break
            }
        }
    }

    /// A server the phone left takes what was shared to it along.
    static func forget(server: String) {
        ShareQueue.forget(server: server)
        if ShareDirectory.load()?.server == server {
            ShareDirectory.forget()
            ShareKey.forget()
        }
    }
}

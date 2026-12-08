import Foundation

/// What the bot and routine editors ask of the server beyond the calls the chats use.
extension Api {
    /// The other coding agents the server can run, and which of them are installed on it. A bot can be put only on an
    /// installed one.
    public func agents() async throws -> [AgentInfo] {
        try await get("/api/agents")
    }
}

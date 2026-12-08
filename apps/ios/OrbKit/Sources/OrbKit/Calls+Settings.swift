import Foundation

/// The settings that belong to the person, not the server: how their bots keep notes and how their voice is turned
/// into words. The server's own settings are in `Calls.swift`.
extension Api {
    public func memorySettings() async throws -> MemorySettings {
        try await get("/api/memory")
    }

    /// Only what is given changes; the server answers a model it cannot use with its own words.
    public func editMemorySettings(_ change: EditMemorySettings) async throws -> MemorySettings {
        try await call("PATCH", "/api/memory", body: change)
    }

    public func voiceSettings() async throws -> VoiceSettings {
        try await get("/api/voice")
    }

    public func editVoiceSettings(_ change: EditVoiceSettings) async throws -> VoiceSettings {
        try await call("PATCH", "/api/voice", body: change)
    }
}

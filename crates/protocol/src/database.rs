//! Whether the server's database file is encrypted, a setting of the vault.

use schemars::JsonSchema;

/// The new database file in the data folder while the server converts it at start; an app that waits for the
/// server to answer waits longer while it is there.
pub const DATABASE_CONVERTING_FILE: &str = "openrustbot.sqlite.converting";
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, Copy, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseEncryption {
    /// What the person wants; the server applies it when it next starts.
    pub on: bool,
    /// How the file is stored now.
    pub encrypted: bool,
}

#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, Copy, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct SetDatabaseEncryption {
    pub on: bool,
}

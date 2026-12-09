//! Whether the server's database file is encrypted, a setting of the vault.

use schemars::JsonSchema;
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

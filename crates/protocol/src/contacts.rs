//! A person's contact details in the vault: the name, email addresses, phone numbers and postal address a bot fills
//! into a form (a delivery address, a sign-up) on a site the person agreed to. The bot sees what it filled on the page
//! afterwards; it does not read the details anywhere else.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// The parts of a record, each empty when not given.
#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ContactParts {
    pub given_name: String,
    pub family_name: String,
    /// The main address first.
    pub emails: Vec<String>,
    /// The main number first.
    pub phones: Vec<String>,
    pub organization: String,
    pub address1: String,
    pub address2: String,
    pub city: String,
    /// A state, province or county.
    pub region: String,
    pub postal_code: String,
    pub country: String,
}

/// `GET /api/vault/contacts`: a record, whole, as its owner sees it.
#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ContactDetails {
    pub id: String,
    /// What the person calls it; empty to go by the name in it.
    pub label: String,
    pub parts: ContactParts,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// The sites it may be filled on without asking again.
    #[serde(default)]
    pub sites: Vec<String>,
    pub created_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_used_at: Option<i64>,
}

#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ContactList {
    pub contacts: Vec<ContactDetails>,
}

/// `POST /api/vault/contacts`: a new record, or with `id` the one it replaces; its agreed sites stay, less
/// `forget_sites`.
#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct NewContactDetails {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default)]
    pub label: String,
    pub parts: ContactParts,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub forget_sites: Vec<String>,
}

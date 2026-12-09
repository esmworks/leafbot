//! OpenAPI documents in a person's vault: APIs their bots list the operations of and call by name. The server builds
//! each request from the document and sends it to the API's own address, with the vault key the person chose.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// `GET /api/vault/apis`: an API as its owner sees it.
#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ApiDocument {
    pub id: String,
    /// The name bots call it by.
    pub name: String,
    /// The document's own title.
    pub title: String,
    /// Where the document is read from; none when it was pasted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spec_url: Option<String>,
    /// Where its requests go.
    pub base_url: String,
    /// The vault key sent with its requests; none for an API that needs none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    pub operations: u32,
    pub created_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub read_at: Option<i64>,
}

#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ApiDocumentList {
    pub apis: Vec<ApiDocument>,
}

/// `POST /api/vault/apis`: a new API, from a document read at `spec_url` or pasted as `spec`.
#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct NewApiDocument {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spec_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spec: Option<String>,
    /// The API's address when the document names none, or another one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    /// The vault key's name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
}

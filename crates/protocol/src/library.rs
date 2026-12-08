//! A bot's library: what went back and forth in one person's chats with it, newest first. The files sent with
//! messages (the person's own and the pictures the bot took), the pages the bot made, and the files in the bot's
//! folder, so they can be found again without scrolling the chats. A bot's folder is shared by everyone who uses it,
//! so each person sees the folders of their own chats in it; one who may change the bot also sees the rest of it.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// What an entry of the library is.
#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum LibraryKind {
    /// A file sent with a message; `GET /api/files/{id}` gives it.
    File,
    /// A page the bot made, which opens at its link.
    Page,
    /// A file in the bot's folder; `GET /api/bots/{bot}/library/file?path=` gives it, `file.id` being its path.
    Folder,
    #[serde(other)]
    #[schemars(skip)]
    Unknown,
}

/// One entry of `GET /api/bots/{bot}/library`.
#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LibraryItem {
    pub kind: LibraryKind,
    /// The file's name, or the page's title.
    pub name: String,
    /// The bot made it (a picture it took, a page); otherwise the person sent it.
    pub by_bot: bool,
    /// The chat it is in; none for a file of the bot's folder outside the folders of chats.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat: Option<String>,
    /// When it was sent or made, in milliseconds since 1970.
    pub at: i64,
    /// A file's id, type and size; for a file of the bot's folder the id is its path there, parts split by `/`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<crate::FileInfo>,
    /// Where a page opens, a path on the server.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
}

/// `GET /api/bots/{bot}/library`.
#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    pub items: Vec<LibraryItem>,
}

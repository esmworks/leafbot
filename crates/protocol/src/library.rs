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

impl LibraryItem {
    /// What names the entry for its folder: a file's id, a folder file's path, a page's link.
    pub fn key(&self) -> String {
        match (&self.file, &self.link) {
            (Some(f), _) => f.id.clone(),
            (None, Some(link)) => link.clone(),
            (None, None) => self.name.clone(),
        }
    }
}

/// `GET /api/bots/{bot}/library`.
#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    pub items: Vec<LibraryItem>,
    /// The person's own folders of this library, by name; a folder's parent is another of them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub folders: Vec<LibraryFolder>,
    /// The folder each placed entry is in, by the entry's key; an entry not named is at the top.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub placement: std::collections::BTreeMap<String, String>,
}

/// A folder a person sorts a bot's library into.
#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LibraryFolder {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
}

/// The most folders a person keeps in one bot's library, and how deep they go.
pub const LIBRARY_FOLDERS_MAX: usize = 500;
pub const LIBRARY_FOLDER_LEVELS: usize = 5;
pub const LIBRARY_FOLDER_NAME_MAX: usize = 80;

/// `POST /api/bots/{bot}/library/folders`: one change to the person's folders; the answer is the library again.
#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum LibraryFolderChange {
    /// A new folder, in `parent` or at the top, with `items` (entry keys) moved into it.
    #[serde(rename_all = "camelCase")]
    Create {
        name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        parent: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        items: Vec<String>,
    },
    Rename { folder: String, name: String },
    /// The folder and the folders in it go; their entries go back to the top.
    Delete { folder: String },
    /// The folder goes into `parent`, or to the top.
    Move {
        folder: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        parent: Option<String>,
    },
    /// The entries go into `folder`, or back to the top.
    Place {
        items: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        folder: Option<String>,
    },
}

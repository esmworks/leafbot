//! Team spaces: groups of the sidebar that belong to the server rather than to one person. A folder keeps one person's
//! own bots in order and opens them to nobody; a bot put in a space is open to the space's members, who talk with it
//! in chats of their own (or also change it, when the space lets its members do so). The owner and the admins manage
//! the spaces and may use every bot in one.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// Who sees a space and how one gets in.
#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SpaceKind {
    /// Everyone sees it and may join.
    Open,
    /// Everyone sees it; joining is asked for, and the owner or an admin answers.
    Closed,
    /// Only its members and those who manage the server see it.
    Secret,
    #[serde(other)]
    #[schemars(skip)]
    Unknown,
}

impl SpaceKind {
    pub fn as_str(self) -> &'static str {
        match self {
            SpaceKind::Open => "open",
            SpaceKind::Closed => "closed",
            SpaceKind::Secret => "secret",
            SpaceKind::Unknown => "unknown",
        }
    }

    /// A kind as the database keeps it; one not known is kept to its members, the safest reading.
    pub fn parse(s: &str) -> SpaceKind {
        match s {
            "open" => SpaceKind::Open,
            "closed" => SpaceKind::Closed,
            _ => SpaceKind::Secret,
        }
    }
}

/// `PUT /api/groups/{group}/members` (the owner or an admin): who is in the space from now on. A person left out
/// is out, and so loses the space's bots; their chats with them stay theirs to read.
#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct SetSpaceMembers {
    pub people: Vec<String>,
}

/// What `POST /api/groups/{group}/join` did.
#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum JoinState {
    /// The person is in the space.
    Joined,
    /// The space is closed: the person's request waits for the owner or an admin.
    Requested,
    #[serde(other)]
    #[schemars(skip)]
    Unknown,
}

/// The answer of `POST /api/groups/{group}/join`.
#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Joined {
    pub state: JoinState,
}

/// `POST /api/groups/{group}/requests/{person}` (the owner or an admin): let the person in, or turn the request
/// down. Either way the request is gone.
#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct AnswerSpaceRequest {
    pub allow: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_kind_the_database_does_not_know_is_read_as_secret() {
        assert_eq!(SpaceKind::parse("open"), SpaceKind::Open);
        assert_eq!(SpaceKind::parse("closed"), SpaceKind::Closed);
        assert_eq!(SpaceKind::parse("secret"), SpaceKind::Secret);
        assert_eq!(SpaceKind::parse("public"), SpaceKind::Secret);
    }

    #[test]
    fn a_kind_from_a_newer_server_is_read_as_unknown() {
        assert_eq!(serde_json::from_str::<SpaceKind>("\"guests\"").unwrap(), SpaceKind::Unknown);
    }
}

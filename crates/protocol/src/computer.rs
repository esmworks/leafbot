//! A bot's own computer as the app sees it: whether it is asleep, starting or on, whether it has a screen, and who
//! has its mouse and keyboard. Only the bot's owner is told about it, since its screen shows what the bot is signed in
//! to.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// The size of every computer's screen, in pixels.
pub const SCREEN_WIDTH: u32 = 1280;
pub const SCREEN_HEIGHT: u32 = 800;

/// Whether the computer runs.
#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, Copy, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum ComputerPhase {
    /// Asleep: stopped, with its files kept.
    #[default]
    Off,
    /// Being made or started (the first start also builds its image, which takes minutes).
    Starting,
    Running,
    #[serde(other)]
    #[schemars(skip)]
    Unknown,
}

/// `GET /api/bots/{bot}/computer` and the `computer` event.
#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ComputerState {
    pub bot: String,
    pub status: ComputerPhase,
    /// It has a screen: it is made from the server's desktop image, not from one the owner chose.
    pub desktop: bool,
    /// The viewer that took the mouse and keyboard (the id a client gave when it opened the screen); while one has,
    /// the bot's steps on the computer wait for it to be handed back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub controller: Option<String>,
    /// The bot is doing something on it now.
    pub busy: bool,
    /// A step of the bot's waits for the person in control to hand it back, to go on from there.
    pub waiting: bool,
    /// Its image is being built, the first time a computer is used on this server.
    #[serde(default)]
    pub preparing: bool,
    /// Why the last start failed, while it is off.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// `POST /api/bots/{bot}/computer/control`: the viewer takes the mouse and keyboard, or gives them back. A viewer
/// takes them only while its screen is open, and gives them back when it closes.
#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ComputerControl {
    pub viewer: String,
    pub on: bool,
}

/// The WebSocket of a computer's screen: RFB (the VNC protocol) in binary frames both ways. The viewer's id goes in
/// `?viewer=`; what it sends with the mouse and keyboard reaches the computer only while it has control.
pub fn screen_path(bot: &str) -> String {
    format!("/api/bots/{bot}/computer/screen")
}

/// A viewer's id as the server takes it.
pub fn valid_viewer(viewer: &str) -> bool {
    (8..=64).contains(&viewer.len()) && viewer.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

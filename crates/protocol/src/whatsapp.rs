//! A person's WhatsApp, linked to the server as one of the account's linked devices, the way WhatsApp Web links: the
//! person scans a QR code with the phone, or types a pairing code on it. Which bot answers there, and who may write,
//! are set apart from the link.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// Where the link stands.
#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, Copy, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum WhatsAppState {
    /// Nothing is linked.
    #[default]
    Off,
    /// A QR code (or pairing code) waits to be used on the phone.
    Linking,
    /// A linked device is reaching WhatsApp.
    Connecting,
    Connected,
    /// The link stopped; `error` says why.
    Error,
}

/// `GET /api/whatsapp`: the person's link.
#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct WhatsAppStatus {
    pub state: WhatsAppState,
    /// What the QR code holds while `linking`; it changes every minute or so, so a client reads the status again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub qr: Option<String>,
    /// The code to type on the phone (Linked devices, Link with phone number instead), when a number was given.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pair_code: Option<String>,
    /// Until when the link in progress waits, in Unix milliseconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link_until: Option<i64>,
    /// The linked account's number, digits only with the country code.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub number: Option<String>,
    /// The name the linked account goes by on WhatsApp.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Why the link stopped or did not finish: `expired`, `loggedOut`, `unreachable`, `banned`, `outdated`,
    /// `replaced` or `failed`; none while it works.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// `POST /api/whatsapp/link`: starts linking a device, in place of the one linked now once the new one is used.
#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct LinkWhatsApp {
    /// The number of the account to link, with the country code: then a pairing code is shown too, for a phone that
    /// cannot scan the screen the QR code is on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phone: Option<String>,
}

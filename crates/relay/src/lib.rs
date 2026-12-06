//! The way to a server through the leafbot.app relay, for a server with no address of its own. The server keeps a
//! socket to the relay; a device asks the account for a ticket, meets the server at the relay, and the two open a
//! WebRTC connection that carries the device's TCP connections to the server's API. Neither end trusts the relay:
//! each proves itself over the DTLS fingerprints of the connection they actually have (see [`proof`]).

pub mod account;
mod channel;
pub mod client;
pub mod host;
pub mod keeper;
pub mod peer;
pub mod proof;
pub mod signal;

pub use ed25519_dalek::SigningKey;

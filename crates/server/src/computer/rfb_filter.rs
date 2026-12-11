//! Reads what a viewer sends to a computer's screen (RFB, the VNC protocol) and drops its mouse, keyboard and clipboard
//! messages unless that viewer has control. The check is here, on the server, so a viewer that ignores "view only"
//! still cannot type into the computer.
//!
//! Client messages after the handshake (type byte first):
//!   0 SetPixelFormat 20 · 2 SetEncodings 4+4n · 3 FramebufferUpdateRequest 10 · 4 KeyEvent 8 ·
//!   5 PointerEvent 6, or 7 when the top bit of the button mask marks extended buttons ·
//!   6 ClientCutText 8+n · 150 EnableContinuousUpdates 10 · 248 Fence 9+n ·
//!   255/0 QEMU extended KeyEvent 12 · 251 SetDesktopSize 8+16n (dropped: the screen keeps its size) · 250 xvp 4
//!   (dropped). Anything else ends the connection, since its length is unknown.

/// Clipboard text larger than this is refused.
const MAX_CUT: usize = 1 << 20;

/// Why a viewer's stream was given up.
#[derive(Debug, PartialEq, Eq)]
pub enum Refused {
    Unknown(u8),
    TooLarge,
    /// A handshake other than version 3.8 with no password: its length differs, and every message after it would be
    /// read out of step.
    Handshake,
}

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Refused::Unknown(t) => write!(f, "unknown message type {t}"),
            Refused::TooLarge => f.write_str("message too large"),
            Refused::Handshake => f.write_str("only RFB 3.8 with security None is taken"),
        }
    }
}

/// What a viewer's handshake must be: version 3.8, then security type 1 (None); its ClientInit byte follows.
const HANDSHAKE: &[u8; 13] = b"RFB 003.008\n\x01";

pub struct RfbFilter {
    /// Handshake bytes still to pass: version (12), security type (1), ClientInit (1).
    handshake: usize,
    buf: Vec<u8>,
}

impl Default for RfbFilter {
    fn default() -> Self {
        RfbFilter { handshake: 14, buf: Vec::new() }
    }
}

impl RfbFilter {
    /// The bytes to send on to the screen, given whether the viewer may use the mouse and keyboard now.
    pub fn push(&mut self, mut data: &[u8], may_input: bool) -> Result<Vec<u8>, Refused> {
        let mut out = Vec::with_capacity(data.len());
        if self.handshake > 0 {
            let n = self.handshake.min(data.len());
            let seen = 14 - self.handshake;
            let (head, rest) = data.split_at(n);
            for (i, b) in head.iter().enumerate() {
                if HANDSHAKE.get(seen + i).is_some_and(|want| want != b) {
                    return Err(Refused::Handshake);
                }
            }
            out.extend_from_slice(head);
            self.handshake -= n;
            data = rest;
        }
        self.buf.extend_from_slice(data);
        let mut at = 0;
        while let Some(rest) = self.buf.get(at..).filter(|r| !r.is_empty()) {
            let Some(len) = length(rest)? else { break };
            let Some(msg) = rest.get(..len) else { break };
            at += len;
            match msg.first() {
                Some(250 | 251) => {}
                Some(4 | 5 | 6 | 255) if !may_input => {}
                _ => out.extend_from_slice(msg),
            }
        }
        self.buf.drain(..at);
        Ok(out)
    }
}

/// The whole length of the message at the start of `b`; none when more bytes are needed to tell.
pub(crate) fn length(b: &[u8]) -> Result<Option<usize>, Refused> {
    let Some(&kind) = b.first() else { return Ok(None) };
    Ok(match kind {
        0 => Some(20),
        2 => b.first_chunk::<4>().map(|[_, _, hi, lo]| 4 + 4 * u16::from_be_bytes([*hi, *lo]) as usize),
        3 => Some(10),
        4 => Some(8),
        5 => b.get(1).map(|flags| if flags & 0x80 != 0 { 7 } else { 6 }),
        6 => match b.get(4..8).and_then(|s| s.first_chunk::<4>()) {
            None => None,
            Some(len) => {
                // A negative length marks the extended clipboard format; its size is the absolute value.
                let n = i32::from_be_bytes(*len).unsigned_abs() as usize;
                if n > MAX_CUT {
                    return Err(Refused::TooLarge);
                }
                Some(8 + n)
            }
        },
        150 => Some(10),
        248 => b.get(8).map(|n| 9 + *n as usize),
        250 => Some(4),
        251 => b.get(6).map(|n| 8 + 16 * *n as usize),
        255 => match b.get(1) {
            None => None,
            Some(0) => Some(12),
            Some(_) => return Err(Refused::Unknown(255)),
        },
        other => return Err(Refused::Unknown(other)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn past_handshake() -> RfbFilter {
        let mut f = RfbFilter::default();
        let hello = b"RFB 003.008\n\x01\x01";
        assert_eq!(f.push(&hello[..5], false).unwrap(), hello[..5].to_vec());
        assert_eq!(f.push(&hello[5..], false).unwrap(), hello[5..].to_vec());
        f
    }

    #[test]
    fn only_the_handshake_the_screen_speaks_is_taken() {
        assert_eq!(RfbFilter::default().push(b"RFB 003.003\n", false), Err(Refused::Handshake));
        assert_eq!(RfbFilter::default().push(b"RFB 003.008\n\x02", false), Err(Refused::Handshake));
    }

    #[test]
    fn a_viewer_without_control_only_asks_for_pictures() {
        let mut f = past_handshake();
        let update = [3, 1, 0, 0, 0, 0, 5, 0, 3, 32];
        let key = [4, 1, 0, 0, 0, 0, 0, 0x61];
        let pointer = [5, 1, 0, 10, 0, 20];
        let cut = [6, 0, 0, 0, 0, 0, 0, 2, b'h', b'i'];
        let all: Vec<u8> = [&update[..], &key, &pointer, &cut].concat();
        assert_eq!(f.push(&all, false).unwrap(), update.to_vec());
        assert_eq!(f.push(&all, true).unwrap(), all);
    }

    #[test]
    fn messages_split_across_reads_are_put_together() {
        let mut f = past_handshake();
        let encodings = [2, 0, 0, 2, 0, 0, 0, 16, 0, 0, 0, 1];
        assert!(f.push(&encodings[..3], true).unwrap().is_empty());
        assert!(f.push(&encodings[3..9], true).unwrap().is_empty());
        assert_eq!(f.push(&encodings[9..], true).unwrap(), encodings.to_vec());
    }

    #[test]
    fn the_screen_keeps_its_size_and_unknown_messages_end_the_stream() {
        let mut f = past_handshake();
        let resize = [251, 0, 5, 0, 3, 32, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        assert!(f.push(&resize, true).unwrap().is_empty());
        assert_eq!(f.push(&[99], true), Err(Refused::Unknown(99)));
        let mut f = past_handshake();
        assert_eq!(f.push(&[6, 0, 0, 0, 0x7f, 0, 0, 0], true), Err(Refused::TooLarge));
    }

    #[test]
    fn an_extended_pointer_event_is_one_byte_longer() {
        let mut f = past_handshake();
        let extended = [5, 0x81, 0, 0, 0, 1, 0, 1];
        assert_eq!(f.push(&extended[..7], true).unwrap(), extended[..7].to_vec());
        assert_eq!(f.push(&extended[7..], true), Err(Refused::Unknown(1)));
    }
}

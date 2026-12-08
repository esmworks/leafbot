//! A site's authenticator codes (TOTP, RFC 6238): six digits from HMAC-SHA1 of the 30-second step, the way the
//! authenticator apps make them by default. A secret set up for another algorithm, length or step is refused when it
//! is kept, rather than giving codes the site would turn down.

use hmac::{Hmac, Mac};
use sha1::Sha1;

const DIGITS: u32 = 6;
const STEP: u64 = 30;
/// The longest secret kept, in bytes; authenticators use 10 to 64.
const SECRET_MAX: usize = 128;

/// The secret's bytes, from its base32 text or an `otpauth://totp/...` link, as a site shows them beside its QR code.
pub fn parse(given: &str) -> Result<Vec<u8>, &'static str> {
    let given = given.trim();
    let text = if given.to_ascii_lowercase().starts_with("otpauth://") {
        let url = url::Url::parse(given).map_err(|_| "the otpauth link cannot be read")?;
        if url.host_str() != Some("totp") {
            return Err("only time-based codes (otpauth://totp) are made");
        }
        let mut secret = None;
        for (k, v) in url.query_pairs() {
            match (k.to_ascii_lowercase().as_str(), v.to_ascii_uppercase().as_str()) {
                ("secret", _) => secret = Some(v.into_owned()),
                ("algorithm", "SHA1") | ("digits", "6") | ("period", "30") => {}
                ("algorithm", _) => return Err("only SHA1 codes are made"),
                ("digits", _) => return Err("only six-digit codes are made"),
                ("period", _) => return Err("only codes that change every 30 seconds are made"),
                _ => {}
            }
        }
        secret.ok_or("the otpauth link has no secret")?
    } else {
        given.to_owned()
    };
    let bytes = base32(&text).ok_or("the secret is not base32 (letters A–Z and digits 2–7)")?;
    if bytes.len() < 10 || bytes.len() > SECRET_MAX {
        return Err("the secret is too short or too long");
    }
    Ok(bytes)
}

/// The code for the moment `unix` seconds.
#[expect(clippy::expect_used, reason = "HMAC takes any key length, and the offset is at most 15 so four bytes of the 20-byte digest follow it")]
pub fn code(secret: &[u8], unix: u64) -> String {
    let mut mac = Hmac::<Sha1>::new_from_slice(secret).expect("any key length");
    mac.update(&(unix / STEP).to_be_bytes());
    let hash: [u8; 20] = mac.finalize().into_bytes().into();
    let at = (hash[19] & 0x0f) as usize;
    let &[b0, b1, b2, b3] = hash.get(at..).and_then(|rest| rest.first_chunk::<4>()).expect("four digest bytes follow the offset");
    let number = u32::from_be_bytes([b0 & 0x7f, b1, b2, b3]);
    format!("{:0width$}", number % 10u32.pow(DIGITS), width = DIGITS as usize)
}

/// How many seconds the code of `unix` has left.
pub fn left(unix: u64) -> u64 {
    STEP - unix % STEP
}

/// The secret as base32 without padding, the way it is kept.
pub fn encode(bytes: &[u8]) -> String {
    const ABC: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let mut out = String::new();
    let (mut buffer, mut bits) = (0u64, 0u32);
    for b in bytes {
        buffer = (buffer << 8) | *b as u64;
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.extend(ABC.get(((buffer >> bits) & 31) as usize).map(|c| *c as char));
        }
        buffer &= (1 << bits) - 1;
    }
    if bits > 0 {
        out.extend(ABC.get(((buffer << (5 - bits)) & 31) as usize).map(|c| *c as char));
    }
    out
}

/// Base32 (RFC 4648) with or without padding, spaces and lower case as people copy them.
fn base32(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let (mut buffer, mut bits) = (0u64, 0u32);
    for c in text.chars().filter(|c| !c.is_whitespace() && *c != '-' && *c != '=') {
        let value = match c.to_ascii_uppercase() {
            c @ 'A'..='Z' => c as u64 - 'A' as u64,
            c @ '2'..='7' => c as u64 - '2' as u64 + 26,
            _ => return None,
        };
        buffer = (buffer << 5) | value;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push((buffer >> bits) as u8);
            buffer &= (1 << bits) - 1;
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_are_those_of_rfc_6238() {
        // Appendix B's SHA1 secret, "12345678901234567890", and its codes cut to six digits.
        let secret = b"12345678901234567890";
        for (at, want) in [(59, "287082"), (1111111109, "081804"), (1111111111, "050471"), (1234567890, "005924"), (2000000000, "279037"), (20000000000, "353130")] {
            assert_eq!(code(secret, at), want, "at {at}");
        }
        assert_eq!((left(59), left(60)), (1, 30));
    }

    #[test]
    fn a_secret_is_read_as_people_copy_it_and_a_link_it_cannot_follow_is_refused() {
        let plain = parse("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ").unwrap();
        assert_eq!(plain, b"12345678901234567890");
        assert_eq!(encode(&plain), "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
        assert_eq!(parse(&encode(b"0123456789abc")).unwrap(), b"0123456789abc");
        assert_eq!(parse("gezd gnbv gy3t qojq gezd gnbv gy3t qojq").unwrap(), plain);
        let link = "otpauth://totp/Example:ada@example.com?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Example&algorithm=SHA1&digits=6&period=30";
        assert_eq!(parse(link).unwrap(), plain);
        assert!(parse("otpauth://totp/x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&digits=8").is_err());
        assert!(parse("otpauth://totp/x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&algorithm=SHA256").is_err());
        assert!(parse("otpauth://hotp/x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ").is_err());
        assert!(parse("not base32 at all!").is_err());
        assert!(parse("GEZDGNBV").is_err(), "too short");
    }
}

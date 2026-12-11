//! A routine's webhook signed by its sender: the person gives the routine the secret the sender signs with, and a call
//! whose signature does not hold is refused. GitHub, Stripe and Standard Webhooks signatures are read as their senders
//! write them, and a plain HMAC-SHA256 of the body in hex as most others do. A delivery a sender sends again (by its
//! id) runs once.

use axum::http::HeaderMap;
use base64::Engine as _;
use hmac::{Hmac, Mac};
use sha2::Sha256;
use std::collections::HashMap;
use std::sync::Mutex;

/// How far a signed time may be from now: older signatures could be a call sent again by someone who saw it.
const SKEW_SECS: i64 = 5 * 60;
/// How long a delivery's id is remembered.
const REMEMBER_MS: i64 = 24 * 60 * 60 * 1000;

fn mac(key: &[u8], parts: &[&[u8]]) -> Vec<u8> {
    let Ok(mut m) = Hmac::<Sha256>::new_from_slice(key) else { return vec![] };
    for p in parts {
        m.update(p);
    }
    m.finalize().into_bytes().to_vec()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn header<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|v| v.to_str().ok()).map(str::trim)
}

/// Whether `body` was signed with `secret` in any of the ways senders sign, at `now_s` (Unix seconds).
pub fn holds(secret: &str, headers: &HeaderMap, body: &[u8], now_s: i64) -> bool {
    let fresh = |t: &str| t.parse::<i64>().is_ok_and(|t| (now_s - t).abs() <= SKEW_SECS);
    // GitHub, and the many that sign the same way: `sha256=<hex>` of the body.
    for name in ["x-hub-signature-256", "x-signature-256", "x-signature", "x-webhook-signature"] {
        if let Some(given) = header(headers, name) {
            let given = given.strip_prefix("sha256=").unwrap_or(given).to_ascii_lowercase();
            if same(given.as_bytes(), hex(&mac(secret.as_bytes(), &[body])).as_bytes()) {
                return true;
            }
        }
    }
    // Stripe: `t=<time>,v1=<hex>` of "<time>.<body>".
    if let Some(given) = header(headers, "stripe-signature") {
        let fields: Vec<(&str, &str)> = given.split(',').filter_map(|f| f.trim().split_once('=')).collect();
        if let Some((_, t)) = fields.iter().find(|(k, _)| *k == "t")
            && fresh(t)
        {
            let want = hex(&mac(secret.as_bytes(), &[t.as_bytes(), b".", body]));
            if fields.iter().any(|(k, v)| *k == "v1" && same(v.as_bytes(), want.as_bytes())) {
                return true;
            }
        }
    }
    // Standard Webhooks (Svix and others): `v1,<base64>` of "<id>.<time>.<body>", with a `whsec_` secret in base64.
    if let (Some(id), Some(t), Some(given)) = (header(headers, "webhook-id"), header(headers, "webhook-timestamp"), header(headers, "webhook-signature"))
        && fresh(t)
    {
        let key = secret.strip_prefix("whsec_").and_then(|k| base64::engine::general_purpose::STANDARD.decode(k).ok()).unwrap_or_else(|| secret.as_bytes().to_vec());
        let want = base64::engine::general_purpose::STANDARD.encode(mac(&key, &[id.as_bytes(), b".", t.as_bytes(), b".", body]));
        if given.split(' ').filter_map(|s| s.strip_prefix("v1,")).any(|s| same(s.as_bytes(), want.as_bytes())) {
            return true;
        }
    }
    false
}

/// The id a sender gives a delivery, which it keeps when it sends the delivery again.
pub fn delivery(headers: &HeaderMap, body: &[u8]) -> Option<String> {
    for name in ["x-github-delivery", "webhook-id", "idempotency-key", "x-delivery-id", "x-request-id"] {
        if let Some(id) = header(headers, name).filter(|i| !i.is_empty()) {
            return Some(id.chars().take(200).collect());
        }
    }
    // Stripe names the event in its body.
    if headers.contains_key("stripe-signature") {
        let v: serde_json::Value = serde_json::from_slice(body).ok()?;
        return v.get("id").and_then(serde_json::Value::as_str).map(|i| i.chars().take(200).collect());
    }
    None
}

/// The values of a webhook body's field for a filter: by dotted path in a JSON body (every item of a list on the way),
/// or the whole body as `body` when it is not JSON.
pub fn values(body: &[u8], field: &str) -> Vec<String> {
    let Ok(v) = serde_json::from_slice::<serde_json::Value>(body) else {
        return if field == "body" { vec![String::from_utf8_lossy(body).into_owned()] } else { vec![] };
    };
    // A filter's fields are in small letters, so a key is found whatever its letters.
    let mut at = vec![&v];
    for part in field.split('.') {
        at = at
            .into_iter()
            .flat_map(|x| match x {
                serde_json::Value::Array(items) => items.iter().filter_map(|i| get(i, part)).collect::<Vec<_>>(),
                other => get(other, part).into_iter().collect(),
            })
            .collect();
    }
    at.into_iter()
        .flat_map(|x| match x {
            serde_json::Value::Array(items) => items.iter().collect::<Vec<_>>(),
            other => vec![other],
        })
        .filter_map(|x| match x {
            serde_json::Value::Null => None,
            serde_json::Value::String(s) => Some(s.clone()),
            other => Some(other.to_string()),
        })
        .collect()
}

/// A key of `x`, whatever its letters.
fn get<'a>(x: &'a serde_json::Value, part: &str) -> Option<&'a serde_json::Value> {
    x.as_object()?.iter().find(|(k, _)| k.eq_ignore_ascii_case(part)).map(|(_, v)| v)
}

/// The deliveries seen lately, by routine and id.
#[derive(Default)]
pub struct Seen(Mutex<HashMap<(String, String), i64>>);

impl Seen {
    /// Notes the delivery `id` to `routine` at `now_ms`; false when it came before.
    pub fn first(&self, routine: &str, id: &str, now_ms: i64) -> bool {
        let mut map = self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        map.retain(|_, at| now_ms - *at < REMEMBER_MS);
        let key = (routine.to_owned(), id.to_owned());
        if map.contains_key(&key) {
            return false;
        }
        // Many ids from a busy sender are kept within bounds by dropping the oldest.
        if map.len() >= 10_000
            && let Some(oldest) = map.iter().min_by_key(|(_, at)| **at).map(|(k, _)| k.clone())
        {
            map.remove(&oldest);
        }
        map.insert(key, now_ms);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    fn with(pairs: &[(&'static str, String)]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for (k, v) in pairs {
            h.insert(*k, HeaderValue::from_str(v).unwrap());
        }
        h
    }

    #[test]
    fn signatures_hold_as_each_sender_writes_them_and_never_with_another_secret() {
        let body = br#"{"id":"evt_1","action":"opened"}"#;
        let now = 1_800_000_000;
        let github = with(&[("x-hub-signature-256", format!("sha256={}", hex(&mac(b"s3cret", &[body]))))]);
        assert!(holds("s3cret", &github, body, now));
        assert!(!holds("other", &github, body, now));
        assert!(!holds("s3cret", &github, b"changed", now));

        let t = now.to_string();
        let stripe = with(&[("stripe-signature", format!("t={t},v1={}", hex(&mac(b"whsec_x", &[t.as_bytes(), b".", body]))))]);
        assert!(holds("whsec_x", &stripe, body, now));
        assert!(!holds("whsec_x", &stripe, body, now + 600), "an old signature is not taken");

        let key = b"0123456789abcdef";
        let secret = format!("whsec_{}", base64::engine::general_purpose::STANDARD.encode(key));
        let sig = base64::engine::general_purpose::STANDARD.encode(mac(key, &[b"msg_1", b".", t.as_bytes(), b".", body]));
        let standard = with(&[("webhook-id", "msg_1".into()), ("webhook-timestamp", t.clone()), ("webhook-signature", format!("v0,zzz v1,{sig}"))]);
        assert!(holds(&secret, &standard, body, now));
        assert_eq!(delivery(&standard, body).as_deref(), Some("msg_1"));
        assert_eq!(delivery(&stripe, body).as_deref(), Some("evt_1"));
        assert!(!holds("s3cret", &HeaderMap::new(), body, now), "an unsigned call does not hold");
    }

    #[test]
    fn a_filter_reads_a_json_body_by_dotted_path_and_plain_words_as_body() {
        let body = br#"{"action":"opened","pull_request":{"base":{"ref":"main"},"labels":[{"name":"bug"},{"name":"ui"}]},"n":3}"#;
        let pass = |f: &str| crate::routine_filter::passes(f, |field| values(body, field));
        assert!(pass("action=opened\npull_request.base.ref=main"));
        assert!(!pass("action=closed"));
        assert!(pass("pull_request.labels.name=ui") && !pass("pull_request.labels.name!=bug"));
        assert!(pass("n=3") && !pass("missing"));
        assert!(crate::routine_filter::passes("data.object.status=paid", |f| values(br#"{"data":{"Object":{"Status":"paid"}}}"#, f)));
        assert!(crate::routine_filter::passes("body~=deploy", |f| values(b"deploy finished", f)));
    }

    #[test]
    fn a_delivery_sent_again_is_seen_once() {
        let seen = Seen::default();
        assert!(seen.first("r", "d1", 0));
        assert!(!seen.first("r", "d1", 1000));
        assert!(seen.first("r2", "d1", 1000));
        assert!(seen.first("r", "d1", REMEMBER_MS + 1));
    }
}

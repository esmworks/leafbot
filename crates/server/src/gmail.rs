//! Gmail's sending and drafts, run by this server rather than by Gmail's MCP server.
//!
//! Reading, searching and labels come from Gmail's own MCP server through the connection. Sending is done here,
//! with the connection's sign-in and Gmail's API, because here a card asks the person first: mail a bot read can
//! hold words written to make it send mail, and nothing else stands between them until there is a way to set what
//! needs asking. A draft sends nothing, so it is made without asking.

use crate::App;
use crate::cards::{self, Confirmed};
use crate::connections::{Row, StoredTool};
use crate::mcp::Caller;
use crate::outbound;
use anyhow::{Context, bail};
use base64::Engine;
use i18n::{Key, Text};
use lettre::message::header::ContentType;
use lettre::message::Mailbox;
use serde_json::{Value, json};

/// Gmail MCP tools that are left out, since these run here instead: the server's own need a confirmation step
/// this client does not offer, and a reply or a forward is a `send_message` with `replyToMessageId`.
pub const RUN_HERE: &[&str] = &["send_message", "reply", "forward", "create_draft", "update_draft", "send_draft"];

const BODY_MAX: usize = 100_000;
const RECIPIENTS_MAX: usize = 50;

fn mail_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "to": { "type": "array", "items": { "type": "string" }, "description": "Addresses, like \"ada@example.com\" or \"Ada <ada@example.com>\"." },
            "cc": { "type": "array", "items": { "type": "string" } },
            "bcc": { "type": "array", "items": { "type": "string" } },
            "subject": { "type": "string" },
            "body": { "type": "string", "description": "Plain text." },
            "replyToMessageId": { "type": "string", "description": "The Gmail id of a message this answers; the mail joins its thread. The subject may then be left out." },
        },
        "required": ["to", "body"],
    })
}

/// The tools run here, as the connection lists them.
pub fn tools() -> Vec<StoredTool> {
    vec![
        StoredTool {
            name: "send_message".into(),
            title: Some("Send mail".into()),
            description: Some(
                "Sends an email from the person's Gmail. A card shows the person the mail first, and it goes only if they press Send; \
                 the result says whether it went. Only works while the person reads this chat; otherwise make a draft with create_draft. \
                 To answer a message, give its id as replyToMessageId."
                    .into(),
            ),
            input_schema: mail_schema(),
            annotations: Some(json!({ "destructiveHint": false, "openWorldHint": true })),
            enabled: true,
            here: true,
        },
        StoredTool {
            name: "create_draft".into(),
            title: Some("Write a draft".into()),
            description: Some("Saves an email as a draft in the person's Gmail, without sending it. The person sends it from Gmail.".into()),
            input_schema: mail_schema(),
            annotations: Some(json!({ "readOnlyHint": false, "openWorldHint": true })),
            enabled: true,
            here: true,
        },
    ]
}

struct Mail {
    to: Vec<Mailbox>,
    cc: Vec<Mailbox>,
    bcc: Vec<Mailbox>,
    subject: Option<String>,
    body: String,
    reply_to: Option<String>,
}

fn addresses(args: &Value, key: &str) -> anyhow::Result<Vec<Mailbox>> {
    let given: Vec<String> = match &args[key] {
        Value::Null => vec![],
        Value::String(s) => s.split(',').map(str::to_owned).collect(),
        Value::Array(a) => a.iter().filter_map(Value::as_str).map(str::to_owned).collect(),
        _ => bail!("{key} is a list of addresses"),
    };
    given
        .iter()
        .map(|a| a.trim())
        .filter(|a| !a.is_empty())
        .map(|a| a.parse::<Mailbox>().map_err(|_| anyhow::anyhow!("{a:?} is not an email address")))
        .collect()
}

fn mail(args: &Value) -> anyhow::Result<Mail> {
    let m = Mail {
        to: addresses(args, "to")?,
        cc: addresses(args, "cc")?,
        bcc: addresses(args, "bcc")?,
        subject: args.get("subject").and_then(Value::as_str).map(|s| s.replace(['\r', '\n'], " ").trim().to_owned()).filter(|s| !s.is_empty()),
        body: args.get("body").and_then(Value::as_str).context("body is needed")?.to_owned(),
        reply_to: args.get("replyToMessageId").and_then(Value::as_str).map(str::to_owned).filter(|s| !s.is_empty()),
    };
    if m.to.is_empty() && m.cc.is_empty() && m.bcc.is_empty() {
        bail!("give at least one address in to");
    }
    if m.to.len() + m.cc.len() + m.bcc.len() > RECIPIENTS_MAX {
        bail!("at most {RECIPIENTS_MAX} addresses");
    }
    if m.body.len() > BODY_MAX {
        bail!("the body is at most {BODY_MAX} bytes");
    }
    if let Some(id) = &m.reply_to
        && !id.bytes().all(|b| b.is_ascii_alphanumeric())
    {
        bail!("replyToMessageId is a Gmail message id");
    }
    Ok(m)
}

/// Runs one of [`tools`].
pub async fn call(app: &App, caller: &Caller, row: &Row, token: &str, name: &str, args: &Value) -> anyhow::Result<String> {
    let m = mail(args)?;
    let api = app.connections.gmail().api;
    let client = app.connections.outbound.client(crate::connections::private_allowed(app, &row.owner));
    let (raw, thread) = compose(client, &api, token, &m).await?;
    match name {
        "create_draft" => {
            let mut message = json!({ "raw": raw });
            if let (Some(t), Some(fields)) = (&thread, message.as_object_mut()) {
                fields.insert("threadId".into(), json!(t));
            }
            let v = gmail(client, token, reqwest::Method::POST, &format!("{api}/drafts"), Some(json!({ "message": message }))).await?;
            Ok(json!({ "status": "draft saved", "draftId": v.get("id"), "note": "Nothing was sent. The person sends the draft from Gmail." }).to_string())
        }
        "send_message" => {
            let bot = app.hub.bot(&caller.bot).await?.map(|(_, b)| b.name).unwrap_or_default();
            let locale = app.locales.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(&caller.person).copied().unwrap_or_default();
            let list = |l: &[Mailbox]| l.iter().map(ToString::to_string).collect::<Vec<_>>().join(", ");
            let mut detail = format!("{}: {}", Text::from(Key::MailTo).render(locale), list(&m.to));
            if !m.cc.is_empty() {
                detail.push_str(&format!("\nCc: {}", list(&m.cc)));
            }
            if !m.bcc.is_empty() {
                detail.push_str(&format!("\nBcc: {}", list(&m.bcc)));
            }
            if let Some(s) = &m.subject {
                detail.push_str(&format!("\n{}: {s}", Text::from(Key::MailSubject).render(locale)));
            }
            detail.push_str(&format!("\n\n{}", m.body));
            let question = Text::with(Key::MailConfirm, [("bot", bot), ("account", row.name.clone())]).render(locale);
            let answer = match cards::confirm(app, caller, &question, &detail, Key::MailSend.into(), Key::MailDontSend.into()).await {
                Ok(a) => a,
                Err(e) => return Ok(not_sent(&format!("{e:#}"))),
            };
            match answer {
                Confirmed::Yes => {
                    let mut body = json!({ "raw": raw });
                    if let (Some(t), Some(fields)) = (&thread, body.as_object_mut()) {
                        fields.insert("threadId".into(), json!(t));
                    }
                    let v = gmail(client, token, reqwest::Method::POST, &format!("{api}/messages/send"), Some(body)).await?;
                    Ok(json!({ "status": "sent", "messageId": v.get("id"), "threadId": v.get("threadId") }).to_string())
                }
                Confirmed::No => Ok(not_sent("The person pressed Don't send.")),
                Confirmed::Expired => Ok(not_sent("Nobody answered the card in time. Make a draft with create_draft so the person can send it.")),
                Confirmed::Wrote(words) => Ok(not_sent(&format!(
                    "The person wrote in the chat instead of pressing Send: {words:?}. Words in the chat do not send mail; if they want it sent, call send_message again for a new card."
                ))),
            }
        }
        other => bail!("no tool {other}"),
    }
}

fn not_sent(why: &str) -> String {
    json!({ "status": "not sent", "note": format!("Nothing was sent. {why}") }).to_string()
}

/// The raw message, base64url, and the thread it joins.
async fn compose(client: &reqwest::Client, api: &str, token: &str, m: &Mail) -> anyhow::Result<(String, Option<String>)> {
    let profile = gmail(client, token, reqwest::Method::GET, &format!("{api}/profile"), None).await?;
    let from: Mailbox = profile.get("emailAddress").and_then(Value::as_str).context("Gmail did not say whose mail this is")?.parse().context("Gmail gave an invalid address")?;
    let mut builder = lettre::Message::builder().from(from).keep_bcc();
    for t in &m.to {
        builder = builder.to(t.clone());
    }
    for c in &m.cc {
        builder = builder.cc(c.clone());
    }
    for b in &m.bcc {
        builder = builder.bcc(b.clone());
    }
    let mut subject = m.subject.clone();
    let mut thread = None;
    if let Some(id) = &m.reply_to {
        let url = format!("{api}/messages/{id}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=References&metadataHeaders=Subject");
        let original = gmail(client, token, reqwest::Method::GET, &url, None).await?;
        let header = |name: &str| {
            original.pointer("/payload/headers")
                .and_then(Value::as_array)
                .and_then(|h| h.iter().find(|x| x.get("name").and_then(Value::as_str).is_some_and(|n| n.eq_ignore_ascii_case(name))))
                .and_then(|x| x.get("value").and_then(Value::as_str))
                .map(str::to_owned)
        };
        thread = original.get("threadId").and_then(Value::as_str).map(str::to_owned);
        if let Some(mid) = header("Message-ID") {
            let refs = header("References").map(|r| format!("{r} {mid}")).unwrap_or_else(|| mid.clone());
            builder = builder.in_reply_to(mid).references(refs);
        }
        if subject.is_none()
            && let Some(s) = header("Subject")
        {
            subject = Some(if s.to_lowercase().starts_with("re:") { s } else { format!("Re: {s}") });
        }
    }
    let message = builder
        .subject(subject.unwrap_or_default())
        .header(ContentType::TEXT_PLAIN)
        .body(m.body.clone())
        .context("the mail cannot be put together")?;
    Ok((base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(message.formatted()), thread))
}

pub(crate) async fn gmail(client: &reqwest::Client, token: &str, method: reqwest::Method, url: &str, body: Option<Value>) -> anyhow::Result<Value> {
    let mut req = client.request(method, url).bearer_auth(token);
    if let Some(b) = body {
        req = req.json(&b);
    }
    let resp = req.send().await.map_err(|e| anyhow::anyhow!("Gmail cannot be reached: {}", outbound::why(e)))?;
    let status = resp.status();
    let v: Value = resp.json().await.unwrap_or_default();
    if !status.is_success() {
        bail!("Gmail refused: {}", v.pointer("/error/message").and_then(Value::as_str).unwrap_or(status.as_str()));
    }
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mail_needs_addresses_that_are_addresses() {
        assert!(mail(&json!({ "to": ["ada@example.com"], "body": "hi" })).is_ok());
        assert!(mail(&json!({ "to": "ada@example.com, Bob <bob@example.com>", "body": "hi" })).unwrap().to.len() == 2);
        assert!(mail(&json!({ "to": [], "body": "hi" })).is_err());
        assert!(mail(&json!({ "to": ["not an address"], "body": "hi" })).is_err());
        assert!(mail(&json!({ "to": ["ada@example.com\r\nBcc: eve@example.com"], "body": "hi" })).is_err());
        assert!(mail(&json!({ "to": ["ada@example.com"], "body": "hi", "replyToMessageId": "../drafts" })).is_err());
        let m = mail(&json!({ "to": ["ada@example.com"], "subject": "a\r\nBcc: eve@example.com", "body": "hi" })).unwrap();
        assert!(!m.subject.unwrap().contains('\n'));
    }
}

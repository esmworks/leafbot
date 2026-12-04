//! The tools the server offers its agents over MCP. A tool works for the caller its process key names; it
//! never takes the chat, bot or person from its arguments.

use crate::App;
use crate::mcp::{Caller, Tool};
use crate::notes::{self, Scope};
use anyhow::{Context, bail};
use serde_json::{Value, json};

pub fn list() -> Vec<Tool> {
    vec![Tool {
        name: "search_chats",
        description: "Search the saved messages of this bot's chats with the person you work for. Every word must \
                      appear; Turkish letters match their plain forms (ı/i, ş/s). Returns the best matches, newest \
                      words first, with the chat title and time.",
        input_schema: json!({
            "type": "object",
            "properties": {
                "query": { "type": "string", "description": "Words to find." },
                "limit": { "type": "integer", "minimum": 1, "maximum": 50, "description": "At most this many (10)." }
            },
            "required": ["query"]
        }),
    },
    Tool {
        name: "memory_search",
        description: "Search your notes: those about your work in this bot and those about the person you work for. \
                      Any word may match; long words also match other endings (kestaneler finds kestane). Notes \
                      marked always given are in your instructions already.",
        input_schema: json!({
            "type": "object",
            "properties": {
                "query": { "type": "string", "description": "Words to find." },
                "limit": { "type": "integer", "minimum": 1, "maximum": 10, "description": "At most this many (5)." }
            },
            "required": ["query"]
        }),
    },
    Tool {
        name: "memory_write",
        description: "Save a note to remember later, one fact per note. about=bot (the default) is about your work \
                      and is seen in all of this bot's chats; about=person is about the person you work for and is \
                      seen by all their bots. Give the id of a note to change it instead of adding one.",
        input_schema: json!({
            "type": "object",
            "properties": {
                "text": { "type": "string", "description": "The note, at most 2000 characters." },
                "about": { "type": "string", "enum": ["bot", "person"] },
                "id": { "type": "string", "description": "A note to change." }
            },
            "required": ["text"]
        }),
    },
    Tool {
        name: "memory_forget",
        description: "Forget a note that is wrong or no longer needed.",
        input_schema: json!({
            "type": "object",
            "properties": { "id": { "type": "string", "description": "The note's id." } },
            "required": ["id"]
        }),
    }]
}

pub async fn call(app: &App, caller: &Caller, name: &str, args: Value) -> anyhow::Result<String> {
    match name {
        "search_chats" => search_chats(app, caller, &args).await,
        "memory_search" => memory_search(app, caller, &args).await,
        "memory_write" => memory_write(app, caller, &args).await,
        "memory_forget" => memory_forget(app, caller, &args).await,
        other => bail!("unknown tool {other}"),
    }
}

async fn search_chats(app: &App, caller: &Caller, args: &Value) -> anyhow::Result<String> {
    let query = args["query"].as_str().context("query is needed")?;
    let limit = args["limit"].as_i64().unwrap_or(10).clamp(1, 50);
    let hits = crate::search::in_bot_chats(&app.hub.read, query, &caller.bot, &caller.person, limit).await?;
    if hits.is_empty() {
        return Ok("No messages match.".into());
    }
    let mut out = String::new();
    for h in hits {
        let text: String = h.text.chars().take(500).collect();
        out.push_str(&format!("[{} · {} · {}]\n{}\n\n", h.chat_title, h.author_kind, iso(h.created_at), text));
    }
    Ok(out.trim_end().to_owned())
}

async fn memory_search(app: &App, caller: &Caller, args: &Value) -> anyhow::Result<String> {
    let query = args["query"].as_str().context("query is needed")?;
    let limit = args["limit"].as_i64().unwrap_or(5).clamp(1, 10);
    let found = notes::search(&app.hub.read, &caller.person, &caller.bot, query, limit).await?;
    if found.is_empty() {
        return Ok("No notes match.".into());
    }
    let lines: Vec<String> = found
        .iter()
        .map(|n| {
            let about = if n.bot.is_some() { "about your work" } else { "about the person" };
            let always = if n.essential { " · always given" } else { "" };
            format!("(note {} · {about}{always} · {}) {}", n.id, iso(n.updated_at), n.text)
        })
        .collect();
    Ok(lines.join("\n\n"))
}

/// A note the caller may see and change, with its owner.
async fn visible_note(app: &App, caller: &Caller, id: &str) -> anyhow::Result<(String, protocol::Note)> {
    match notes::get(&app.hub.read, id).await? {
        Some((owner, note)) if notes::visible(&note, &owner, &caller.person, &caller.bot) => Ok((owner, note)),
        _ => bail!("There is no note {id} here."),
    }
}

async fn memory_write(app: &App, caller: &Caller, args: &Value) -> anyhow::Result<String> {
    let text = args["text"].as_str().context("text is needed")?;
    if let Some(id) = args["id"].as_str().filter(|i| !i.is_empty()) {
        let (owner, _) = visible_note(app, caller, id).await?;
        let note = notes::update(&app.hub, id, Some(text), None, "bot").await?;
        if note.essential {
            notes::restart_agents(app, &owner, note.bot.as_deref()).await?;
        }
        return Ok(format!("Changed note {id}."));
    }
    let scope = match args["about"].as_str() {
        None | Some("bot") => Scope::Bot(&caller.bot),
        Some("person") => Scope::Person,
        Some(other) => bail!("about is bot or person, not {other}"),
    };
    // A bot's notes belong to the bot's owner; a person's to that person.
    let owner = match scope {
        Scope::Bot(b) => app.hub.bot_owner(b).unwrap_or_else(|| caller.person.clone()),
        Scope::Person => caller.person.clone(),
    };
    let (note, new) = notes::create(&app.hub, &owner, scope, text, false, "bot").await?;
    Ok(if new { format!("Saved note {}.", note.id) } else { format!("That note was saved already as {}.", note.id) })
}

async fn memory_forget(app: &App, caller: &Caller, args: &Value) -> anyhow::Result<String> {
    let id = args["id"].as_str().context("id is needed")?;
    let (owner, _) = visible_note(app, caller, id).await?;
    if let Some(note) = notes::delete(&app.hub, id).await?
        && note.essential
    {
        notes::restart_agents(app, &owner, note.bot.as_deref()).await?;
    }
    Ok(format!("Forgot note {id}."))
}

/// Unix milliseconds as a UTC time an agent reads easily.
pub fn iso(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let (y, m, d) = civil(days);
    format!("{y:04}-{m:02}-{d:02} {:02}:{:02} UTC", rem / 3600, rem % 3600 / 60)
}

/// Days since 1970-01-01 to a calendar date (Howard Hinnant's algorithm).
pub fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

#[cfg(test)]
mod tests {
    #[test]
    fn times_read_as_utc_dates() {
        assert_eq!(super::iso(0), "1970-01-01 00:00 UTC");
        assert_eq!(super::iso(1_796_342_400_000), "2026-12-04 00:00 UTC");
        assert_eq!(super::iso(951_782_400_000), "2000-02-29 00:00 UTC");
    }
}

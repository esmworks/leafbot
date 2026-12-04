//! The tools the server offers its agents over MCP. A tool works for the caller its process key names; it
//! never takes the chat, bot or person from its arguments.

use crate::App;
use crate::mcp::{Caller, Tool};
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
    }]
}

pub async fn call(app: &App, caller: &Caller, name: &str, args: Value) -> anyhow::Result<String> {
    match name {
        "search_chats" => search_chats(app, caller, &args).await,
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

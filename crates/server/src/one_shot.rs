//! One question to a model and its one answer, outside a turn: for the small jobs beside a chat that need a model's
//! judgement (going over what a bot noted, deciding a routine's condition, a bot's advisor). A bot on Claude asks
//! through the Claude CLI; a bot on codezal asks its provider directly with its owner's key, so the text goes where
//! the bot's own turns already go. Bots on other agents get no answer here, rather than their chats going to a
//! provider they never use. A bot over its spending limit gets no answer, and what an answer costs is
//! written to the bot's usage.

use crate::App;
use crate::hub::ChatRow;
use engine::complete::Completion;
use serde_json::{Value, json};
use std::time::Duration;

/// The longest answer asked for, in tokens: these jobs want a short verdict or a list of changes.
const MAX_TOKENS: u32 = 4000;

/// Which model answers.
#[derive(Clone, Copy, Debug)]
pub enum Model<'a> {
    /// A small, quick model of the bot's engine: Haiku for Claude; on codezal the bot's own model, as no smaller one
    /// of its provider is known.
    Small,
    /// The bot's own model.
    Own,
    /// A model given by name: a Claude model, or `provider/model` for codezal.
    Named(&'a str),
}

/// Asks once, for `chat`'s bot. `system` holds only fixed instructions (for Claude it goes on a command line);
/// what is private goes in `user`. `usage_id` names the job in the bot's usage (`memory-review-…`); when `chat` has a
/// running turn and `usage_id` is none, the cost goes on that turn. `script` is the answer under the script engine,
/// which tests run.
#[expect(clippy::too_many_arguments)]
pub async fn ask(
    app: &App,
    chat: &ChatRow,
    model: Model<'_>,
    system: &str,
    user: &str,
    wait: Duration,
    usage_id: Option<&str>,
    script: impl FnOnce() -> String,
) -> anyhow::Result<Completion> {
    if let Some(why) = crate::usage::reached(app, chat).await? {
        anyhow::bail!("{}", why.render(i18n::Locale::En));
    }
    let answer = match (&app.config.engine, chat.engine.as_str()) {
        (crate::EngineChoice::Script, _) => {
            let usage = engine::ModelUsage { model: "script-one-shot".into(), input_tokens: 10, output_tokens: 5, cost_usd: Some(0.0), ..Default::default() };
            Completion { text: script(), usage: engine::Usage { models: vec![usage] } }
        }
        (_, "codezal") => {
            let named = match model {
                Model::Named(m) => m.to_owned(),
                Model::Small | Model::Own => chat.bot.model.clone().unwrap_or_default(),
            };
            provider(app, chat, &named, system, user, wait).await?
        }
        (crate::EngineChoice::Claude(config), "claude") => {
            let named = match model {
                Model::Named(m) => m.to_owned(),
                Model::Own => chat.bot.model.clone().filter(|m| !m.is_empty() && !m.contains('/')).unwrap_or_else(|| "sonnet".into()),
                Model::Small => "haiku".into(),
            };
            let scratch = Scratch(app.config.data_dir.join("private").join(format!("ask-{}", uuid::Uuid::new_v4())));
            engine::complete::claude(config, &scratch.0, &named, system, user, wait).await?
        }
        // Other agents' chats are not sent to a provider their bot never uses; these jobs are left undone for them.
        (_, other) => anyhow::bail!("a {other} bot has no model this server asks on the side"),
    };
    match usage_id {
        Some(id) => crate::usage::record_in(app, chat, id, &answer.usage).await?,
        None => crate::usage::record(app, chat, &answer.usage).await?,
    }
    Ok(answer)
}

/// Asks a codezal bot's provider with its owner's key: Anthropic's messages API, or chat completions, which every
/// other provider here speaks.
async fn provider(app: &App, chat: &ChatRow, model: &str, system: &str, user: &str, wait: Duration) -> anyhow::Result<Completion> {
    let (provider_id, id) = engine::codezal::split_model(model).ok_or_else(|| anyhow::anyhow!("{}", engine::codezal::model_problem(model).unwrap_or_default()))?;
    let owner = chat.bot.owner.as_deref().unwrap_or(&chat.owner);
    let (sealed, base_url) = app.hub.provider_key(owner, provider_id).await?.ok_or_else(|| anyhow::anyhow!("the bot's owner has no key for {provider_id}"))?;
    let api_key = app.secrets.open(&sealed, &crate::secrets::provider_bound(owner, provider_id)).ok_or_else(|| anyhow::anyhow!("the key for {provider_id} cannot be read"))?;
    let given = engine::codezal::Provider { id: provider_id.into(), api_key, base_url };
    let (api, base, headers) = engine::codezal::endpoint(&given);
    let anthropic = api == "anthropic";
    let (url, body) = if anthropic {
        let url = if base.ends_with("/v1") { format!("{base}/messages") } else { format!("{base}/v1/messages") };
        (url, json!({"model": id, "max_tokens": MAX_TOKENS, "system": system, "messages": [{"role": "user", "content": user}]}))
    } else {
        (
            format!("{base}/chat/completions"),
            json!({"model": id, "max_tokens": MAX_TOKENS, "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]}),
        )
    };
    let mut request = app.http.post(&url).timeout(wait).json(&body);
    for (k, v) in &headers {
        request = request.header(k, v);
    }
    if anthropic {
        request = request.header("anthropic-version", "2023-06-01");
    }
    let response = request.send().await.map_err(|e| anyhow::anyhow!("cannot reach {provider_id}: {}", e.without_url()))?;
    let status = response.status();
    let v: Value = response.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        let why = v.pointer("/error/message").and_then(Value::as_str).unwrap_or("no reason given");
        anyhow::bail!("{provider_id} answered {status}: {why}");
    }
    parse(&v, anthropic, model).ok_or_else(|| anyhow::anyhow!("{provider_id} gave no answer"))
}

/// The text and the tokens of a provider's answer.
fn parse(v: &Value, anthropic: bool, model: &str) -> Option<Completion> {
    let count = |p: &str| v.pointer(p).and_then(Value::as_u64).unwrap_or(0);
    let (text, input, output) = if anthropic {
        let text: String = v.get("content")?.as_array()?.iter().filter_map(|c| c.get("text").and_then(Value::as_str)).collect();
        (text, count("/usage/input_tokens"), count("/usage/output_tokens"))
    } else {
        let text = v.pointer("/choices/0/message/content")?.as_str()?.to_owned();
        (text, count("/usage/prompt_tokens"), count("/usage/completion_tokens"))
    };
    let usage = engine::ModelUsage { model: model.to_owned(), input_tokens: input, output_tokens: output, ..Default::default() };
    Some(Completion { text, usage: engine::Usage { models: vec![usage] } })
}

/// The first JSON object in a model's answer, which may wrap it in words or a code fence.
pub fn json_in(text: &str) -> Option<Value> {
    let (start, end) = (text.find('{')?, text.rfind('}')?);
    serde_json::from_str(text.get(start..=end)?).ok()
}

/// Keeps handed-over text from closing or opening a tag of its own inside the data.
pub fn data(s: &str) -> String {
    s.replace('<', "\\u003c")
}

/// An empty folder for one question, removed with it.
struct Scratch(std::path::PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_answer_shapes_give_their_text_and_tokens() {
        let a = json!({"content": [{"type": "text", "text": "yes"}], "usage": {"input_tokens": 12, "output_tokens": 1}});
        let got = parse(&a, true, "anthropic/claude-haiku").unwrap();
        assert_eq!((got.text.as_str(), got.usage.models[0].input_tokens), ("yes", 12));
        let o = json!({"choices": [{"message": {"content": "no"}}], "usage": {"prompt_tokens": 7, "completion_tokens": 2}});
        let got = parse(&o, false, "openai/gpt-5-mini").unwrap();
        assert_eq!((got.text.as_str(), got.usage.models[0].output_tokens), ("no", 2));
        assert!(parse(&json!({"error": {}}), false, "x").is_none());
    }

    #[test]
    fn json_is_found_inside_words_and_fences() {
        assert_eq!(json_in("Sure:\n```json\n{\"answer\": \"yes\"}\n```").unwrap()["answer"], "yes");
        assert!(json_in("no json").is_none());
    }
}

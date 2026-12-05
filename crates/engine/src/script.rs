//! A driver that answers without any agent: it writes back the person's text a few characters at a time.
//! The server and both clients are tested with it, so no real turn is spent on them.
//!
//! In a group chat, `say "words"` in what is asked answers exactly those words, `(at)` read as `@` (so a test can make a bot name another), and `recall` answers everything the session was told.
//!
//! Text with the word `think` starts with a thought, `blank` with one without words, as Claude Code gives them; `tool` adds one tool call; `fail` ends the turn failed; `hush` answers only `NO_REPLY`, as a
//! routine's bot with nothing to report; a request for a meeting's minutes (it asks for "only a JSON object") is answered with
//! fixed minutes, unless it holds `[plain]`, which is answered as any text is, so the fallback for an answer without JSON can be tried; `slow` writes slowly, `slowest` takes minutes. A turn that ends reports one
//! token per character and costs a cent, or what follows `spend ` (`spend 2.5`).

use crate::{End, Event, ModelUsage, Usage};
use std::collections::VecDeque;
use std::time::Duration;

#[derive(Default)]
pub struct Script {
    queue: VecDeque<Event>,
    step: Duration,
    running: bool,
}

impl Script {
    pub fn new() -> Self {
        Script::default()
    }

    pub async fn start_turn(&mut self, text: &str) -> anyhow::Result<()> {
        anyhow::ensure!(!self.running, "a turn is already running");
        self.running = true;
        self.step = if text.contains("slowest") {
            Duration::from_secs(3)
        } else if text.contains("slow") {
            Duration::from_millis(250)
        } else {
            Duration::from_millis(30)
        };
        // What a group chat's bot is asked is the last paragraph; the paragraphs before it are what it was told.
        let asked = text.rsplit("\n\n").next().unwrap_or(text);
        let answer = if let Some(said) = asked.split_once("say \"").and_then(|(_, rest)| rest.split_once('"')) {
            // `(at)` stands for `@`, so what asks for the answer does not name the bot the answer names.
            said.0.replace("(at)", "@")
        } else if asked.contains("recall") {
            // Everything the session was told, with the @ of a mention made harmless so it does not reach another bot.
            text.replace('@', "(at)")
        } else if text.contains("hush") {
            "NO_REPLY".to_owned()
        } else if text.contains("Answer with only a JSON object") && !text.contains("[plain]") {
            MINUTES.to_owned()
        } else {
            format!("You wrote: {text}")
        };
        let chars: Vec<char> = answer.chars().collect();
        let (first, rest) = chars.split_at(chars.len() / 2);
        if text.contains("blank") {
            self.queue.push_back(Event::Thought(String::new()));
        }
        if text.contains("think") {
            for chunk in ["**Reading the message**\n\n", "The person asked ", "for a thought first."] {
                self.queue.push_back(Event::Thought(chunk.into()));
            }
        }
        for chunk in first.chunks(4) {
            self.queue.push_back(Event::Text(chunk.iter().collect()));
        }
        if text.contains("tool") {
            self.queue.push_back(Event::ToolStarted { id: "tool-1".into(), name: "Bash".into() });
            self.queue.push_back(Event::ToolTitled { id: "tool-1".into(), title: "Running the script's command".into() });
            self.queue.push_back(Event::ToolEnded { id: "tool-1".into(), failed: false });
            self.queue.push_back(Event::Text("\n\n".into()));
        }
        for chunk in rest.chunks(4) {
            self.queue.push_back(Event::Text(chunk.iter().collect()));
        }
        self.queue.push_back(Event::Usage(Usage {
            models: vec![ModelUsage {
                model: "script".into(),
                input_tokens: text.chars().count() as u64,
                output_tokens: chars.len() as u64,
                cost_usd: Some(spend(text).unwrap_or(0.01)),
                ..Default::default()
            }],
        }));
        let end = if text.contains("fail") { End::Failed("The script was asked to fail.".into()) } else { End::Done };
        self.queue.push_back(Event::Ended(end));
        Ok(())
    }

    pub async fn next_event(&mut self) -> Option<Event> {
        if !self.running {
            return std::future::pending().await;
        }
        tokio::time::sleep(self.step).await;
        let event = self.queue.pop_front()?;
        if matches!(event, Event::Ended(_)) {
            self.running = false;
        }
        Some(event)
    }

    pub async fn stop(&mut self) -> anyhow::Result<()> {
        if self.running {
            self.queue.clear();
            self.queue.push_back(Event::Ended(End::Stopped));
        }
        Ok(())
    }

    pub async fn close(&mut self) {}
}

/// The minutes the script writes when asked for them.
const MINUTES: &str = r#"{"title":"Script minutes","summary":"The team met and agreed to ship on Friday.","decisions":["Ship on Friday"],"actions":[{"text":"Send the offer","owner":"Ayşe","due":"2026-12-10"},{"text":"Book the room","owner":"","due":null}],"questions":["Who pays for the trip?"]}"#;

/// The amount after `spend ` in the text.
fn spend(text: &str) -> Option<f64> {
    let rest = &text[text.find("spend ")? + 6..];
    rest.split_whitespace().next()?.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn writes_back_the_text_and_ends() {
        let mut s = Script::new();
        s.start_turn("hi tool").await.unwrap();
        let mut text = String::new();
        let mut tools = 0;
        loop {
            match s.next_event().await.unwrap() {
                Event::Text(t) => text.push_str(&t),
                Event::ToolStarted { .. } => tools += 1,
                Event::ToolEnded { .. } | Event::ToolTitled { .. } | Event::Thought(_) => {}
                Event::Usage(u) => assert_eq!(u.models[0].cost_usd, Some(0.01)),
                Event::Ended(end) => {
                    assert_eq!(end, End::Done);
                    break;
                }
            }
        }
        assert_eq!(text.replace("\n\n", ""), "You wrote: hi tool");
        assert_eq!(tools, 1);
    }

    #[test]
    fn the_text_sets_what_a_turn_costs() {
        assert_eq!(spend("please spend 2.5 now"), Some(2.5));
        assert_eq!(spend("spend"), None);
        assert_eq!(spend("hello"), None);
    }

    #[tokio::test]
    async fn stop_ends_the_turn_stopped() {
        let mut s = Script::new();
        s.start_turn("a long text to write back").await.unwrap();
        s.next_event().await.unwrap();
        s.stop().await.unwrap();
        assert_eq!(s.next_event().await, Some(Event::Ended(End::Stopped)));
    }
}

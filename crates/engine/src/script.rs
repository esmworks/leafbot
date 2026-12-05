//! A driver that answers without any agent: it writes back the person's text a few characters at a time.
//! The server and both clients are tested with it, so no real turn is spent on them.
//!
//! Text with the word `think` starts with a thought, `blank` with one without words, as Claude Code gives them; `tool` adds one tool call; `fail` ends the turn failed; `hush` answers only `NO_REPLY`, as a
//! routine's bot with nothing to report; `slow` writes slowly, `slowest` takes minutes.

use crate::{End, Event};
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
        let answer = if text.contains("hush") { "NO_REPLY".to_owned() } else { format!("You wrote: {text}") };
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
            self.queue.push_back(Event::ToolEnded { id: "tool-1".into(), failed: false });
            self.queue.push_back(Event::Text("\n\n".into()));
        }
        for chunk in rest.chunks(4) {
            self.queue.push_back(Event::Text(chunk.iter().collect()));
        }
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
                Event::ToolEnded { .. } | Event::Thought(_) => {}
                Event::Ended(end) => {
                    assert_eq!(end, End::Done);
                    break;
                }
            }
        }
        assert_eq!(text.replace("\n\n", ""), "You wrote: hi tool");
        assert_eq!(tools, 1);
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

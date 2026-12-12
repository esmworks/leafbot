//! The words of a Claude answer. They come in pieces (`text_delta`) while the model writes them, and each text block
//! comes once more whole, on the `assistant` line the CLI writes after the block's pieces. A piece the CLI leaves out
//! would leave the answer short, shown and saved, so the whole block fills in what its pieces did not bring, and
//! pieces of a block that came whole are not told twice.

use serde_json::Value;

/// What of this turn's text was told, block by block.
#[derive(Default)]
pub(crate) struct Words {
    /// Text was told in this turn, so the next block is set apart from it.
    told: bool,
    /// What was told of the current block, without what set it apart.
    block: String,
    /// The current block came whole; a piece of it after that would repeat it.
    whole: bool,
}

impl Words {
    /// Whether text was told in this turn.
    pub(crate) fn told(&self) -> bool {
        self.told
    }

    /// A text block starts (`content_block_start`).
    pub(crate) fn block_started(&mut self) {
        self.block.clear();
        self.whole = false;
    }

    /// A piece of the current block, as it is to be shown.
    pub(crate) fn piece(&mut self, text: &str) -> Option<String> {
        if text.is_empty() || self.whole {
            return None;
        }
        Some(self.tell(text))
    }

    /// The current block whole: what its pieces did not bring, as it is to be shown. Nothing when the pieces brought
    /// it all, or when they told something else, which is left as it was rather than told twice.
    pub(crate) fn whole_block(&mut self, text: &str) -> Option<String> {
        if text.is_empty() {
            return None;
        }
        if self.whole {
            // No block started since the last one came whole: the stream left this block out entirely, unless it
            // is the same block again.
            if text == self.block {
                return None;
            }
            self.block.clear();
        }
        self.whole = true;
        let rest = text.strip_prefix(self.block.as_str()).filter(|r| !r.is_empty())?;
        Some(self.tell(rest))
    }

    fn tell(&mut self, text: &str) -> String {
        // Two text blocks in a row would otherwise run together.
        let apart = self.block.is_empty() && self.told;
        self.block.push_str(text);
        self.told = true;
        if apart { format!("\n\n{text}") } else { text.to_owned() }
    }
}

/// The text of an `assistant` line of the main conversation, when the line holds one text block of an answer. A line
/// that reports an error holds the error's words, and a line the CLI makes up itself (model `<synthetic>`) is no
/// answer of the model; neither is told as the answer. A line with several text blocks is left to its pieces, as it
/// cannot be told which of them the pieces brought.
pub(crate) fn answer_text(v: &Value) -> Option<&str> {
    if v.get("error").is_some_and(|e| !e.is_null()) {
        return None;
    }
    let message = v.get("message")?;
    if message.get("model").and_then(Value::as_str) == Some("<synthetic>") {
        return None;
    }
    let mut texts = message
        .get("content")?
        .as_array()?
        .iter()
        .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
        .map(|b| b.get("text").and_then(Value::as_str).unwrap_or_default());
    let text = texts.next()?;
    if texts.next().is_some() { None } else { Some(text) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Event;
    use crate::claude::{Output, Parser};
    use serde_json::json;

    const RECORDED: &str = include_str!("../../../fixtures/claude-2.1.326/events.jsonl");

    fn is_text_delta(line: &str) -> bool {
        serde_json::from_str::<Value>(line).is_ok_and(|v| v.pointer("/event/delta/type").and_then(Value::as_str) == Some("text_delta"))
    }

    fn text_of<'a>(lines: impl Iterator<Item = &'a str>) -> String {
        let mut p = Parser::default();
        p.begin_turn();
        lines
            .flat_map(|l| p.feed(l))
            .filter_map(|o| match o {
                Output::Event(Event::Text(t)) => Some(t),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn the_recorded_answer_is_whole_without_its_last_pieces_or_any() {
        let all = text_of(RECORDED.lines());
        assert!(all.starts_with("hello from "), "{all}");
        assert_eq!(text_of(RECORDED.lines().filter(|l| !is_text_delta(l))), all, "every piece left out");
        let lines: Vec<&str> = RECORDED.lines().collect();
        let last_pieces_out = lines.iter().enumerate().filter(|(i, l)| !is_text_delta(l) || lines.get(i + 1).is_some_and(|n| is_text_delta(n))).map(|(_, l)| *l);
        assert_eq!(text_of(last_pieces_out), all, "the last piece of each block left out");
    }

    /// Text already shown cannot be taken back, so a block missing a piece in its middle stays as its pieces told it,
    /// and is not told again whole after them.
    #[test]
    fn a_recorded_block_missing_pieces_in_its_middle_is_not_told_twice() {
        let all = text_of(RECORDED.lines());
        let mut n = 0;
        let some = text_of(RECORDED.lines().filter(|l| {
            if !is_text_delta(l) {
                return true;
            }
            n += 1;
            n % 2 == 0
        }));
        assert!(some.len() < all.len(), "{some}");
    }

    fn start() -> String {
        json!({"type": "stream_event", "parent_tool_use_id": null, "event": {"type": "content_block_start", "content_block": {"type": "text", "text": ""}}}).to_string()
    }

    fn delta(t: &str) -> String {
        json!({"type": "stream_event", "parent_tool_use_id": null, "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": t}}}).to_string()
    }

    fn assistant(t: &str) -> Value {
        json!({"type": "assistant", "parent_tool_use_id": null, "message": {"id": "m", "model": "claude-opus-5-5", "content": [{"type": "text", "text": t}]}})
    }

    #[test]
    fn a_block_given_only_whole_is_set_apart_from_the_one_before() {
        let lines = [start(), delta("one"), assistant("one").to_string(), start(), assistant("two").to_string()];
        assert_eq!(text_of(lines.iter().map(String::as_str)), "one\n\ntwo");
        // With no start at all for the second block.
        let lines = [start(), delta("one"), assistant("one").to_string(), assistant("two").to_string()];
        assert_eq!(text_of(lines.iter().map(String::as_str)), "one\n\ntwo");
    }

    #[test]
    fn pieces_after_the_whole_block_and_the_same_block_again_are_not_told_twice() {
        let lines = [start(), delta("he"), assistant("hello").to_string(), delta("llo"), assistant("hello").to_string()];
        assert_eq!(text_of(lines.iter().map(String::as_str)), "hello");
    }

    #[test]
    fn a_whole_block_that_differs_from_its_pieces_leaves_them_as_they_were() {
        let lines = [start(), delta("hello"), assistant("goodbye").to_string()];
        assert_eq!(text_of(lines.iter().map(String::as_str)), "hello");
    }

    #[test]
    fn errors_made_up_lines_sub_agents_and_several_blocks_are_not_the_answer() {
        let mut error = assistant("Credit balance is too low");
        error["error"] = json!("billing_error");
        let mut synthetic = assistant("No response requested.");
        synthetic["message"]["model"] = json!("<synthetic>");
        let mut sub_agent = assistant("what the sub-agent found");
        sub_agent["parent_tool_use_id"] = json!("toolu_1");
        let mut several = assistant("a");
        several["message"]["content"] = json!([{"type": "text", "text": "a"}, {"type": "text", "text": "b"}]);
        for line in [error, synthetic, sub_agent, several] {
            assert_eq!(text_of(std::iter::once(line.to_string().as_str())), "", "{line}");
        }
    }
}

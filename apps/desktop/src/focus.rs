//! What a chat shows of a bot's turn: its final answer, the cards it put to the person and the files it sent. The
//! tool calls, the thinking and the words it wrote between them are how it worked, so they are folded away; one press
//! on "Tüm konuşma" under the reply opens the whole turn, and the choice is kept for that turn while the app runs.
//! A preference on this computer opens every turn.

use protocol::Part;

/// Where the answer starts: the parts after the last tool call or thought. `None` for a turn that did no work, which
/// is all answer.
fn answer_from(parts: &[Part]) -> Option<usize> {
    parts.iter().rposition(|p| matches!(p, Part::Tool { .. } | Part::Thought { .. })).map(|i| i + 1)
}

/// Which parts of a turn stay when it is folded. A saved turn that ended without any words after its work (stopped
/// or failed mid-step) keeps its last words, so the chat does not show an empty reply; a running turn does not, its
/// step shows on the line under it.
pub fn kept(parts: &[Part], running: bool) -> Vec<bool> {
    let from = answer_from(parts);
    let mut keep: Vec<bool> = parts
        .iter()
        .enumerate()
        .map(|(i, p)| match p {
            Part::Card { .. } | Part::File { .. } => true,
            Part::Text { .. } => from.is_none_or(|f| i >= f),
            Part::Tool { .. } | Part::Thought { .. } | Part::Unknown => false,
        })
        .collect();
    let words = |p: &Part| matches!(p, Part::Text { text } if !text.trim().is_empty());
    if !running
        && !parts.iter().zip(&keep).any(|(p, k)| *k && words(p))
        && let Some(last) = parts.iter().rposition(words)
        && let Some(k) = keep.get_mut(last)
    {
        *k = true;
    }
    keep
}

/// Whether folding hides anything worth opening: a tool call, thinking with words, or words that are not the answer.
pub fn hides(parts: &[Part], running: bool) -> bool {
    let keep = kept(parts, running);
    parts.iter().zip(&keep).any(|(p, k)| {
        !k && match p {
            Part::Tool { .. } => true,
            Part::Thought { text, .. } => !text.trim().is_empty(),
            Part::Text { text } => !text.trim().is_empty(),
            _ => false,
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use protocol::ToolStatus;

    fn text(t: &str) -> Part {
        Part::Text { text: t.into() }
    }
    fn tool() -> Part {
        Part::Tool { id: "t".into(), name: "Bash".into(), status: ToolStatus::Completed, title: None }
    }
    fn thought(t: &str) -> Part {
        Part::Thought { text: t.into(), started_at: 1, ended_at: Some(2) }
    }

    #[test]
    fn a_turn_without_work_is_all_answer() {
        let parts = [text("Merhaba"), Part::Card { id: "c".into() }];
        assert_eq!(kept(&parts, false), [true, true]);
        assert!(!hides(&parts, false));
    }

    #[test]
    fn work_and_the_words_before_it_fold_and_the_answer_stays() {
        let parts = [thought("düşünüyor"), text("Bakıyorum."), tool(), text("Disk %96 dolu"), Part::Card { id: "c".into() }];
        assert_eq!(kept(&parts, false), [false, false, false, true, true]);
        assert!(hides(&parts, false));
    }

    #[test]
    fn a_thought_without_words_is_not_worth_opening() {
        assert!(!hides(&[thought(" "), text("Tamam")], false));
    }

    #[test]
    fn a_saved_turn_that_ended_at_a_step_keeps_its_last_words_but_a_running_one_does_not() {
        let parts = [text("Bakıyorum."), tool()];
        assert_eq!(kept(&parts, false), [true, false]);
        assert_eq!(kept(&parts, true), [false, false]);
    }
}

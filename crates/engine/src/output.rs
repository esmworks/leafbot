//! Reading what an agent process writes, and the words of it a person is shown when the process ends.

use tokio::io::{AsyncBufRead, AsyncBufReadExt};

/// The next line `reader` gives, without its line ending, or `None` at its end. A line that is not valid UTF-8 is
/// read with its bad bytes replaced, rather than ending the reading: a reader that stopped would make a live
/// process look gone, or leave its error output undrained until the pipe fills and the process blocks.
///
/// A line is kept to [`LINE_MAX`] bytes and the rest of it is passed over: a process that writes without ever ending
/// a line would otherwise fill the server's memory. A cut line is no whole message, so it is read as none.
pub async fn next_line<R: AsyncBufRead + Unpin>(reader: &mut R, buf: &mut Vec<u8>) -> Option<String> {
    next_line_within(reader, buf, LINE_MAX).await
}

/// The most of one line that is kept.
pub const LINE_MAX: usize = 64 << 20;

async fn next_line_within<R: AsyncBufRead + Unpin>(reader: &mut R, buf: &mut Vec<u8>, most: usize) -> Option<String> {
    buf.clear();
    let (mut read, mut cut) = (0usize, false);
    loop {
        let chunk = reader.fill_buf().await.ok()?;
        if chunk.is_empty() {
            break;
        }
        let end = chunk.iter().position(|&b| b == b'\n');
        let used = end.map_or(chunk.len(), |i| i + 1);
        let room = most.saturating_sub(buf.len());
        cut |= used > room;
        buf.extend_from_slice(chunk.get(..used.min(room)).unwrap_or_default());
        reader.consume(used);
        read += used;
        if end.is_some() {
            break;
        }
    }
    if read == 0 {
        return None;
    }
    if cut {
        tracing::warn!(bytes = read, "an agent wrote a line longer than is kept; the rest of it was passed over");
    }
    while matches!(buf.last(), Some(b'\n' | b'\r')) {
        buf.pop();
    }
    Some(String::from_utf8_lossy(buf).into_owned())
}

/// The most a person is shown of what an agent wrote last.
const MOST: usize = 300;

/// What a person is told of an agent's last error output: its last line that says something, with colour codes
/// taken out, keys and tokens hidden, and cut short. Log lines below an error, runtime warnings and stack frames
/// are passed over, since they rarely say why the agent stopped.
pub fn last_words(tail: &[String]) -> Option<String> {
    tail.iter().rev().map(|l| plain(l)).find(|l| says_something(l)).map(|l| short(&hide_secrets(&l)))
}

/// Why an agent that ended in the middle of a turn did, in words for the person.
pub fn stopped_unexpectedly(tail: &[String]) -> String {
    match last_words(tail) {
        Some(last) => format!("The agent stopped unexpectedly: {last}"),
        None => "The agent stopped unexpectedly.".into(),
    }
}

/// `line` without terminal colour and cursor codes.
fn plain(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            if chars.peek() == Some(&'[') {
                chars.next();
                // A control sequence ends at its first letter.
                for c in chars.by_ref() {
                    if c.is_ascii_alphabetic() || c == '~' {
                        break;
                    }
                }
            } else {
                chars.next();
            }
            continue;
        }
        if !c.is_control() || c == '\t' {
            out.push(c);
        }
    }
    out.trim().to_owned()
}

fn says_something(line: &str) -> bool {
    if line.is_empty() || line.starts_with("at ") || line.starts_with("(node:") || line.starts_with("(Use `node --trace") {
        return false;
    }
    let upper = line.to_ascii_uppercase();
    let quiet = ["DEBUG", "TRACE", "INFO", "WARN"];
    !quiet.iter().any(|level| {
        upper.starts_with(level) || upper.starts_with(&format!("[{level}")) || upper.contains(&format!(" {level} ")) && upper.find(level).is_some_and(|i| i < 40)
    })
}

/// `text` with what looks like an API key, a bearer token or a `key=` value replaced by stars, line by line: for what
/// an agent printed or failed with before it is shown or written to the log.
pub fn without_secrets(text: &str) -> String {
    text.split('\n').map(hide_secrets).collect::<Vec<_>>().join("\n")
}

/// An agent's last lines of error output, as they are written to the log.
pub fn logged(lines: &[String]) -> String {
    without_secrets(&lines.join("\n"))
}

/// `line` with what looks like an API key, a bearer token or a `key=` value replaced by stars.
fn hide_secrets(line: &str) -> String {
    let mut words: Vec<String> = vec![];
    let mut hide_next = false;
    for word in line.split(' ') {
        let lower = word.to_ascii_lowercase();
        if hide_next {
            // `Authorization: Bearer <token>`: the scheme stays, the token after it is hidden.
            if ["bearer", "basic", "token", "digest"].contains(&lower.as_str()) {
                words.push(word.to_owned());
                continue;
            }
            hide_next = false;
            words.push("***".into());
            continue;
        }
        if lower == "bearer" || lower == "authorization:" {
            hide_next = true;
            words.push(word.to_owned());
        } else if let Some(at) = secret_value_at(&lower) {
            words.push(format!("{}***", &word[..at]));
        } else if looks_like_key(word) {
            words.push("***".into());
        } else {
            words.push(word.to_owned());
        }
    }
    words.join(" ")
}

/// Where the value starts in `key=…`, `token=…`, `password:…` and the like.
fn secret_value_at(lower: &str) -> Option<usize> {
    ["api_key=", "apikey=", "key=", "token=", "secret=", "password=", "api_key:", "token:", "password:"]
        .iter()
        .find_map(|name| lower.find(name).map(|i| i + name.len()))
        .filter(|&at| at < lower.len())
}

fn looks_like_key(word: &str) -> bool {
    let word = word.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_');
    let prefixed = ["sk-", "sk_", "ghp_", "gho_", "github_pat_", "xox", "AIza", "glpat-"].iter().any(|p| word.starts_with(p));
    prefixed && word.len() >= 16
}

fn short(line: &str) -> String {
    if line.chars().count() <= MOST {
        return line.to_owned();
    }
    let mut cut: String = line.chars().take(MOST - 1).collect();
    cut.push('…');
    cut
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lines(all: &[&str]) -> Vec<String> {
        all.iter().map(|l| (*l).to_owned()).collect()
    }

    #[test]
    fn the_last_line_that_says_why_is_kept_and_the_noise_after_it_passed_over() {
        let tail = lines(&[
            "\u{1b}[31mError: could not reach the API\u{1b}[0m",
            "    at Object.<anonymous> (/x/cli.js:1:2)",
            "(node:123) Warning: something deprecated",
            "  ",
        ]);
        assert_eq!(last_words(&tail).as_deref(), Some("Error: could not reach the API"));
        assert_eq!(last_words(&lines(&["INFO starting", "WARN slow"])), None);
        assert_eq!(stopped_unexpectedly(&[]), "The agent stopped unexpectedly.");
    }

    #[test]
    fn keys_and_tokens_are_hidden_and_a_long_line_cut() {
        let said = last_words(&lines(&["refused sk-ant-api03-abcdefghijklmnop with Bearer abc.def and token=xyz123"])).unwrap();
        assert_eq!(said, "refused *** with Bearer *** and token=***");
        let long = "e".repeat(1000);
        assert_eq!(last_words(&[long]).unwrap().chars().count(), MOST);
    }

    #[tokio::test]
    async fn a_line_that_is_not_utf8_is_read_and_the_reading_goes_on() {
        let bytes: &[u8] = b"one\r\n\xff\xfebad\nthree";
        let mut reader = tokio::io::BufReader::new(bytes);
        let mut buf = vec![];
        assert_eq!(next_line(&mut reader, &mut buf).await.as_deref(), Some("one"));
        assert_eq!(next_line(&mut reader, &mut buf).await.as_deref(), Some("\u{fffd}\u{fffd}bad"));
        assert_eq!(next_line(&mut reader, &mut buf).await.as_deref(), Some("three"));
        assert_eq!(next_line(&mut reader, &mut buf).await, None);
    }

    #[tokio::test]
    async fn a_line_longer_than_is_kept_is_cut_and_the_next_one_read_whole() {
        let bytes = [b"x".repeat(50).as_slice(), b"\nshort\n", b"y".repeat(30).as_slice()].concat();
        // A small buffer, so the long line comes in many pieces.
        let mut reader = tokio::io::BufReader::with_capacity(7, bytes.as_slice());
        let mut buf = vec![];
        assert_eq!(next_line_within(&mut reader, &mut buf, 20).await, Some("x".repeat(20)));
        assert_eq!(next_line_within(&mut reader, &mut buf, 20).await.as_deref(), Some("short"));
        assert_eq!(next_line_within(&mut reader, &mut buf, 20).await, Some("y".repeat(20)), "a last line with no end");
        assert_eq!(next_line_within(&mut reader, &mut buf, 20).await, None);
        assert!(buf.capacity() < 64, "no more than is kept is held");
    }

    #[test]
    fn a_failure_or_a_log_line_never_carries_a_key() {
        let said = without_secrets("Request failed: 401\nAuthorization: Bearer abc.def\nused sk-ant-api03-0123456789abcdef");
        assert_eq!(said, "Request failed: 401\nAuthorization: Bearer ***\nused ***");
        assert_eq!(logged(&lines(&["token=xyz123 rejected"])), "token=*** rejected");
    }
}

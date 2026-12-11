//! Which skill a step loaded: a call of Claude's Skill tool, or a read of a skill's `SKILL.md` (by a read tool or a
//! command that shows a file), for the usage report's count of skills.

/// A skill's name as a folder may have it.
pub fn valid(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && name.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ':'))
}

/// The skill whose `SKILL.md` a path names: `.../skills/<name>/SKILL.md`.
pub fn in_path(path: &str) -> Option<String> {
    let rest = path.strip_suffix("/SKILL.md")?;
    let (parent, name) = rest.rsplit_once('/')?;
    (parent == "skills" || parent.ends_with("/skills")).then(|| name.to_owned()).filter(|n| valid(n) && !n.contains(':'))
}

/// The skills a shell line reads the `SKILL.md` of with a command that shows a file; an edit in place is no load.
pub fn in_command(line: &str) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    for command in line.split([';', '|', '&', '\n']) {
        let mut words = command.split_whitespace();
        let Some(program) = words.next() else { continue };
        let program = program.rsplit('/').next().unwrap_or(program);
        if !matches!(program, "cat" | "sed" | "head" | "tail" | "nl" | "bat" | "less" | "more" | "awk") {
            continue;
        }
        let words: Vec<&str> = words.collect();
        if program == "sed" && words.iter().any(|w| w.starts_with("-i") || *w == "--in-place") {
            continue;
        }
        for w in words.iter().take_while(|w| !w.starts_with('>')) {
            let w = w.trim_matches(|c| matches!(c, '\'' | '"' | '`' | '(' | ')'));
            if let Some(name) = in_path(w)
                && !out.iter().any(|(n, _)| *n == name)
            {
                out.push((name, w.to_owned()));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_skill_is_loaded_by_its_file_read_or_shown() {
        assert_eq!(in_path("/w/.claude/skills/pdf/SKILL.md").as_deref(), Some("pdf"));
        assert_eq!(in_path("skills/pdf/SKILL.md").as_deref(), Some("pdf"));
        assert_eq!(in_path("/w/notes/pdf/SKILL.md"), None);
        assert_eq!(in_command("cat ~/.claude/skills/pdf/SKILL.md && ls"), vec![("pdf".to_owned(), "~/.claude/skills/pdf/SKILL.md".to_owned())]);
        assert!(in_command("sed -i s/a/b/ skills/pdf/SKILL.md").is_empty(), "an edit is no load");
        assert!(in_command("rm skills/pdf/SKILL.md").is_empty());
        assert!(valid("anthropic-skills:pdf") && !valid("../x"));
    }
}

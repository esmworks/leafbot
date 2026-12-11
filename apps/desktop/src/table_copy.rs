//! The tables in a reply, for copying one out as Markdown or as CSV: a table pasted into a sheet or a document should
//! not need retyping.

/// A table as its Markdown lines and its cells, its header row first.
#[derive(Debug, PartialEq)]
pub struct Table {
    pub markdown: String,
    pub rows: Vec<Vec<String>>,
}

/// The cells of a `| a | b |` line; an escaped `\|` stays in its cell.
fn cells(line: &str) -> Vec<String> {
    let inner = line.trim();
    let inner = inner.strip_prefix('|').unwrap_or(inner);
    let inner = inner.strip_suffix('|').filter(|_| !inner.ends_with("\\|")).unwrap_or(inner);
    let mut out = vec![];
    let mut cell = String::new();
    let mut chars = inner.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' if chars.peek() == Some(&'|') => {
                cell.push('|');
                chars.next();
            }
            '|' => out.push(std::mem::take(&mut cell).trim().to_owned()),
            _ => cell.push(c),
        }
    }
    out.push(cell.trim().to_owned());
    out
}

/// Whether the line is the `|---|:--:|` one under a table's header.
fn is_rule(line: &str) -> bool {
    let c = cells(line);
    !c.is_empty() && c.iter().all(|x| !x.is_empty() && x.trim_matches(':').chars().all(|ch| ch == '-') && x.contains('-'))
}

/// The tables in `text`, outside code blocks.
pub fn tables(text: &str) -> Vec<Table> {
    let lines: Vec<&str> = text.lines().collect();
    let mut out = vec![];
    let mut fenced = false;
    let mut i = 0;
    while i < lines.len() {
        let line = lines.get(i).copied().unwrap_or_default();
        if line.trim_start().starts_with("```") || line.trim_start().starts_with("~~~") {
            fenced = !fenced;
            i += 1;
            continue;
        }
        let next = lines.get(i + 1).copied();
        if !fenced && line.contains('|') && next.is_some_and(is_rule) {
            let mut end = i + 2;
            while lines.get(end).is_some_and(|l| l.contains('|') && !l.trim().is_empty()) {
                end += 1;
            }
            let block = lines.get(i..end).unwrap_or_default();
            let rows = block.iter().enumerate().filter(|(n, _)| *n != 1).map(|(_, l)| cells(l)).collect();
            out.push(Table { markdown: block.iter().map(|l| l.trim()).collect::<Vec<_>>().join("\n"), rows });
            i = end;
            continue;
        }
        i += 1;
    }
    out
}

/// The rows as CSV: a cell with a comma, a quote or a line break is quoted, its quotes doubled.
pub fn csv(rows: &[Vec<String>]) -> String {
    let field = |c: &String| {
        let plain = c.replace("**", "").replace('`', "");
        if plain.contains([',', '"', '\n', '\r']) { format!("\"{}\"", plain.replace('"', "\"\"")) } else { plain }
    };
    rows.iter().map(|r| r.iter().map(field).collect::<Vec<_>>().join(",")).collect::<Vec<_>>().join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reply_s_tables_copy_as_markdown_and_as_csv() {
        let reply = "Here:\n\n| Name | Price |\n|:-----|------:|\n| Fan, 40 cm | `12` |\n| \"Big\" \\| small | **8** |\n\nAnd code:\n```\n| a | b |\n|---|---|\n```\n";
        let found = tables(reply);
        assert_eq!(found.len(), 1, "a table in a code block is not one");
        let t = &found[0];
        assert_eq!(t.markdown, "| Name | Price |\n|:-----|------:|\n| Fan, 40 cm | `12` |\n| \"Big\" \\| small | **8** |");
        assert_eq!(csv(&t.rows), "Name,Price\n\"Fan, 40 cm\",12\n\"\"\"Big\"\" | small\",8");
        assert!(tables("a | b\nnot a rule").is_empty());
    }
}

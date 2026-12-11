//! The tables in a reply, for copying one out as Markdown or as CSV: a table pasted into a sheet or a document should
//! not need retyping. A table is also sorted by a column, for reading a long one.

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
    spans(&lines)
        .into_iter()
        .map(|(i, end)| {
            let block = lines.get(i..end).unwrap_or_default();
            let rows = block.iter().enumerate().filter(|(n, _)| *n != 1).map(|(_, l)| cells(l)).collect();
            Table { markdown: block.iter().map(|l| l.trim()).collect::<Vec<_>>().join("\n"), rows }
        })
        .collect()
}

/// A cell as a number, when it reads as one: `1.250,50`, `%12`, `$3.5`, `**40**`.
fn number(cell: &str) -> Option<f64> {
    let plain: String = cell.replace("**", "").replace('`', "").chars().filter(|c| c.is_ascii_digit() || matches!(c, '.' | ',' | '-')).collect();
    if plain.is_empty() || !cell.chars().any(|c| c.is_ascii_digit()) {
        return None;
    }
    protocol::written_number(&plain)
}

/// `text` with the rows of its `table`-th table in the order of `column`: from the least, or from the most when they
/// are in that order already. A column of numbers is sorted as numbers, any other by its words. None when there is
/// no such table or column.
pub fn sorted(text: &str, table: usize, column: usize) -> Option<String> {
    let lines: Vec<&str> = text.lines().collect();
    let (start, end) = *spans(&lines).get(table)?;
    let body: Vec<&str> = lines.get(start + 2..end)?.to_vec();
    if cells(lines.get(start)?).len() <= column {
        return None;
    }
    let key = |l: &&str| cells(l).get(column).cloned().unwrap_or_default();
    let numbers = body.iter().all(|l| { let k = key(l); k.is_empty() || number(&k).is_some() });
    let order = |a: &&str, b: &&str| {
        let (a, b) = (key(a), key(b));
        if numbers {
            number(&a).unwrap_or(f64::MIN).total_cmp(&number(&b).unwrap_or(f64::MIN))
        } else {
            crate::discover::fold(&a).cmp(&crate::discover::fold(&b))
        }
    };
    let mut rows = body.clone();
    rows.sort_by(order);
    if rows == body {
        rows.sort_by(|a, b| order(b, a));
    }
    let mut out: Vec<&str> = lines.get(..start + 2)?.to_vec();
    out.extend(rows);
    out.extend(lines.get(end..).unwrap_or_default());
    let mut joined = out.join("\n");
    if text.ends_with('\n') {
        joined.push('\n');
    }
    Some(joined)
}

/// Where each table of `lines` starts and ends, outside code blocks.
fn spans(lines: &[&str]) -> Vec<(usize, usize)> {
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
            out.push((i, end));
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
    fn a_table_is_sorted_by_a_column_and_the_other_way_the_second_time() {
        let text = "Prices:\n\n| Item | Price |\n|---|---:|\n| Lamp | 1.250,50 |\n| Cup | 9 |\n| Desk | 300 |\n\nThat is all.";
        let up = sorted(text, 0, 1).unwrap();
        assert_eq!(tables(&up)[0].rows.iter().map(|r| r[0].as_str()).collect::<Vec<_>>(), ["Item", "Cup", "Desk", "Lamp"], "as numbers");
        assert!(up.starts_with("Prices:\n\n") && up.ends_with("\n\nThat is all."));
        let down = sorted(&up, 0, 1).unwrap();
        assert_eq!(tables(&down)[0].rows.iter().map(|r| r[0].as_str()).collect::<Vec<_>>(), ["Item", "Lamp", "Desk", "Cup"]);
        let by_name = sorted(text, 0, 0).unwrap();
        assert_eq!(tables(&by_name)[0].rows.iter().map(|r| r[0].as_str()).collect::<Vec<_>>(), ["Item", "Cup", "Desk", "Lamp"]);
        assert!(sorted(text, 0, 2).is_none() && sorted(text, 1, 0).is_none());
    }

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

//! The name a tool caller most likely meant, when the one it gave matches nothing: an agent that writes "Reseacher"
//! is told "Researcher" exists rather than only that its bot does not.

/// The one of `names` closest to `given`, when it is close: a name that contains it or that it contains, or one a
/// couple of letters away. None when nothing is near or two are equally near.
pub(crate) fn closest<'a>(given: &str, names: impl IntoIterator<Item = &'a str>) -> Option<&'a str> {
    let given = given.trim().to_lowercase();
    if given.is_empty() {
        return None;
    }
    let mut best: Option<(usize, &str)> = None;
    let mut tied = false;
    for name in names {
        let lower = name.to_lowercase();
        // A short name is found inside too many others, and two letters are half of it.
        let contains = (given.chars().count() >= 3 && lower.contains(&given)) || (lower.chars().count() >= 3 && given.contains(&lower));
        let d = if contains { 0 } else { distance(&given, &lower) };
        let most = if given.chars().count() < 5 { 1 } else { 2.max(given.chars().count() / 4) };
        if d > most {
            continue;
        }
        match best {
            Some((b, _)) if d > b => {}
            Some((b, _)) if d == b => tied = true,
            _ => {
                best = Some((d, name));
                tied = false;
            }
        }
    }
    best.filter(|_| !tied).map(|(_, n)| n)
}

/// Letters to add, take away or change to turn `a` into `b`.
fn distance(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.chars().enumerate() {
        let mut row = Vec::with_capacity(b.len() + 1);
        row.push(i + 1);
        for (j, cb) in b.iter().enumerate() {
            let change = prev.get(j).map_or(usize::MAX, |d| d.saturating_add(usize::from(ca != *cb)));
            let take = prev.get(j + 1).map_or(usize::MAX, |d| d.saturating_add(1));
            let add = row.last().map_or(usize::MAX, |d: &usize| d.saturating_add(1));
            row.push(change.min(take).min(add));
        }
        prev = row;
    }
    prev.last().copied().unwrap_or(0)
}

/// " Did you mean X?" when one name is close, else nothing.
pub(crate) fn did_you_mean<'a>(given: &str, names: impl IntoIterator<Item = &'a str>) -> String {
    closest(given, names).map(|n| format!(" Did you mean {n}?")).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_near_name_is_offered_and_a_far_or_tied_one_is_not() {
        let names = ["Researcher", "Writer", "Mail helper"];
        assert_eq!(closest("Reseacher", names), Some("Researcher"));
        assert_eq!(closest("mail", names), Some("Mail helper"));
        assert_eq!(closest("Accountant", names), None);
        assert_eq!(closest("er", ["Writer", "Researcher"]), None, "two contain it");
        assert_eq!(did_you_mean("writr", names), " Did you mean Writer?");
        assert_eq!(closest("Al", ["Ali", "Alp"]), None);
        assert_eq!(closest("Bob", ["Bo", "Rob"]), None, "a short name gets one letter and no containment of two");
    }
}

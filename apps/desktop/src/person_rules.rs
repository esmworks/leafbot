//! Settings › General's rules for all the person's bots: what they never do, always ask about, and do without asking
//! when they ask first, read before each bot's own lists on its page. Each add or remove is sent at once, as a
//! permission is not something to leave half-saved; the server's words answer a rule it cannot read.

use crate::Host;
use crate::panels::Loaded;
use crate::settings::{empty, inline_field, item};
use crate::text::t;
use protocol::PersonRules;
use rune::{El, TextEdit, row};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

#[derive(Clone, Copy)]
enum List {
    Block,
    Ask,
    Allow,
}

impl List {
    fn key(self) -> &'static str {
        match self {
            List::Block => "block",
            List::Ask => "ask",
            List::Allow => "allow",
        }
    }

    fn of(self, r: &PersonRules) -> &Vec<String> {
        match self {
            List::Block => &r.block,
            List::Ask => &r.ask,
            List::Allow => &r.allow,
        }
    }

    fn of_mut(self, r: &mut PersonRules) -> &mut Vec<String> {
        match self {
            List::Block => &mut r.block,
            List::Ask => &mut r.ask,
            List::Allow => &mut r.allow,
        }
    }

    fn field(self) -> fn(&mut Host) -> &mut TextEdit {
        match self {
            List::Block => |s| &mut s.settings.person_rule_block,
            List::Ask => |s| &mut s.settings.person_rule_ask,
            List::Allow => |s| &mut s.settings.person_rule_allow,
        }
    }

    fn submit(self) -> fn(&mut Host) {
        match self {
            List::Block => |s| s.add_person_rule(List::Block),
            List::Ask => |s| s.add_person_rule(List::Ask),
            List::Allow => |s| s.add_person_rule(List::Allow),
        }
    }
}

pub(crate) fn load(s: &Host) {
    let api = s.api.clone();
    // An older server has no such list; nothing is shown then.
    s.job(async move { Ok(api.person_rules().await.map(Loaded::PersonRules).unwrap_or(Loaded::Done)) });
}

fn list(s: &Host, p: &Pal, rules: &PersonRules, which: List, title: &str, hint: &str) -> El {
    let key = which.key();
    let mut rows: Vec<El> = which
        .of(rules)
        .iter()
        .enumerate()
        .map(|(i, rule)| {
            let gone = rule.clone();
            let remove = button(p, &format!("person-rule-{key}-drop-{i}"), t!("botpage_rule_remove"), Variant::Neutral, None, true)
                .on_press(move |s: &mut Host| s.change_person_rules(which, &gone, false));
            item(p, &format!("person-rule-{key}-{i}"), None, rule.clone(), None, vec![remove])
        })
        .collect();
    if rows.is_empty() {
        rows.push(empty(p, &format!("person-rules-{key}-empty"), t!("botpage_no_rules")));
    }
    let field = which.field();
    let add = button(p, &format!("person-rule-{key}-add-button"), t!("botpage_rule_add"), Variant::Neutral, None, true).on_press(move |s: &mut Host| s.add_person_rule(which));
    let value = match which {
        List::Block => &s.settings.person_rule_block,
        List::Ask => &s.settings.person_rule_ask,
        List::Allow => &s.settings.person_rule_allow,
    };
    rows.push(
        row()
            .key(format!("person-rule-{key}-add"))
            .w_full()
            .min_h(56.0)
            .px(16.0)
            .py(12.0)
            .gap(12.0)
            .center_y()
            .child(inline_field(p, &format!("person-rule-{key}"), t!("botpage_rule_placeholder"), value, field, which.submit()))
            .child(add),
    );
    crate::settings::card(p, &format!("person-rules-{key}"), Some(title), Some(hint.into()), rows)
}

pub(crate) fn card(s: &Host, p: &Pal) -> Vec<El> {
    let Some(rules) = &s.settings.person_rules else { return vec![] };
    vec![
        list(s, p, rules, List::Block, t!("person_rules_block_title"), t!("person_rules_block_hint")),
        list(s, p, rules, List::Ask, t!("person_rules_ask_title"), t!("person_rules_ask_hint")),
        list(s, p, rules, List::Allow, t!("person_rules_allow_title"), t!("person_rules_allow_hint")),
    ]
}

impl Host {
    fn add_person_rule(&mut self, which: List) {
        let edit = (which.field())(self);
        let written = edit.text.clone();
        *edit = TextEdit::new("");
        self.change_person_rules(which, &written, true);
    }

    fn change_person_rules(&mut self, which: List, rule: &str, add: bool) {
        let Some(current) = &self.settings.person_rules else { return };
        let rule = rule.trim();
        let mut next = current.clone();
        let list = which.of_mut(&mut next);
        if add {
            if rule.is_empty() || list.iter().any(|r| r == rule) {
                return;
            }
            list.push(rule.to_owned());
        } else {
            list.retain(|r| r != rule);
        }
        let api = self.api.clone();
        self.act(async move { Ok(Loaded::PersonRules(api.put_person_rules(&next).await?)) });
    }
}

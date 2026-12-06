//! Keşfet › Beceriler: the person's skills, gathered from their bots' folders with how many of them have each, and
//! the catalog's, by kind of work. A skill's page gives it to a bot or takes it from one; a new skill is written
//! once and given to the bots picked.

use std::collections::BTreeMap;

use protocol::{CatalogSkill, SkillText};
use rune::tok::type_;
use rune::{Color, El, TextEdit, TextStyle, col, el, icon, row, spacer, text, text_input};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

use crate::discover::{Part, back, found, grid, heading, own_bots, reading, search, section};
use crate::panels::{self, Loaded};
use crate::text::t;
use crate::ui::{Ask, YesFor};
use crate::{Host, shell};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Filter {
    #[default]
    All,
    Yours,
    Catalog,
}

#[derive(Default)]
pub struct Skills {
    pub find: TextEdit,
    pub filter: Filter,
    /// The skill whose page is open, by name.
    pub open: Option<String>,
    /// The open skill's instructions, read from a bot that has it, for a skill the catalog does not hold.
    pub text: Option<SkillText>,
    /// A new skill being written, and the bots it goes to.
    pub writing: bool,
    pub name: TextEdit,
    pub description: TextEdit,
    pub body: TextEdit,
    pub to: Vec<String>,
}

/// One of the person's skills: its name, and which of their bots have it.
struct Own {
    name: String,
    description: String,
    bots: Vec<String>,
}

/// The person's skills by name, from every one of their bots read so far.
fn gather(s: &Host) -> Vec<Own> {
    let mut by: BTreeMap<String, Own> = BTreeMap::new();
    for bot in own_bots(s) {
        for k in s.discover.own.get(&bot.id).into_iter().flatten() {
            let o = by.entry(k.name.clone()).or_insert_with(|| Own { name: k.name.clone(), description: k.description.clone(), bots: vec![] });
            o.bots.push(bot.id.clone());
        }
    }
    by.into_values().collect()
}

/// A skill's name as a person reads it: the catalog's title, else its name with spaces, starting with a capital.
fn title(s: &Host, name: &str) -> String {
    if let Some(k) = catalog_skill(s, name) {
        return k.title.clone();
    }
    let spaced = name.replace(['-', '_'], " ");
    let mut c = spaced.chars();
    c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
}

fn catalog_skill<'a>(s: &'a Host, name: &str) -> Option<&'a CatalogSkill> {
    s.discover.catalog.as_ref()?.skills.iter().find(|k| k.name == name)
}

/// A skill's mark: the sparkles on a soft tile.
pub(crate) fn mark(p: &Pal, size: f32) -> El {
    el().w(size).h(size).radius(size / 2.0).fill(p.accent.alpha(0.14)).center().child(icon(&shell::SPARKLES, size * 0.5).color(p.accent))
}

fn card(p: &Pal, key: String, name: &str, title: String, description: &str, under: El, end: Option<El>) -> El {
    let open = name.to_owned();
    row()
        .key(key)
        .role("button")
        .label(title.clone())
        .w_full()
        .h(96.0)
        .px(16.0)
        .gap(14.0)
        .radius(16.0)
        .center_y()
        .border(1.0, p.border_muted)
        .hover(p.layer1)
        .child(mark(p, 40.0))
        .child(
            col()
                .key("skill-words")
                .grow(1.0)
                .min_w(0.0)
                .gap(3.0)
                .child(text(title).font(TextStyle::new(15.0, 500.0)).color(p.text).truncate())
                .child(text(description.to_owned()).font(type_::LABEL).color(p.muted).truncate())
                .child(under),
        )
        .children(end)
        .on_press(move |s: &mut Host| s.open_skill(&open))
}

fn on_line(p: &Pal, on: usize, all: usize) -> El {
    let words = if on == 0 { t!("discover_skill_on_none").to_owned() } else { t!("discover_skill_on_in", on = on, all = all.max(on)) };
    row()
        .key("skill-on")
        .gap(6.0)
        .center_y()
        .child(el().w(7.0).h(7.0).radius(3.5).fill(if on > 0 { p.success } else { p.faint }))
        .child(text(words).font(type_::LABEL).color(p.muted))
}

pub fn view(s: &Host, p: &Pal) -> Vec<El> {
    let k = &s.discover.skills;
    let new = button(p, "skills-new", t!("discover_skills_new"), Variant::Neutral, None, true).on_press(|s: &mut Host| s.write_skill());
    let Some(c) = &s.discover.catalog else {
        return vec![heading(p, t!("discover_skills_title"), t!("discover_skills_sub"), vec![]), reading(p)];
    };
    if k.writing {
        return writing(s, p);
    }
    if let Some(name) = k.open.clone() {
        return page(s, p, &name);
    }
    let chip = |key: &str, label: &str, f: Filter| panels::choice(p, key, label, k.filter == f).on_press(move |s: &mut Host| s.discover.skills.filter = f);
    let mut out = vec![
        heading(p, t!("discover_skills_title"), t!("discover_skills_sub"), vec![new]),
        row()
            .key("skills-tools")
            .w_full()
            .gap(12.0)
            .center_y()
            .child(search(p, "skills-find", &k.find, t!("discover_skills_search"), |s| &mut s.discover.skills.find))
            .child(chip("skills-all", t!("discover_filter_all"), Filter::All))
            .child(chip("skills-yours", t!("discover_skills_yours_short"), Filter::Yours))
            .child(chip("skills-catalog", t!("discover_skills_catalog"), Filter::Catalog)),
    ];
    let find = k.find.text.trim();
    let total = own_bots(s).len();
    let mine = gather(s);
    if k.filter != Filter::Catalog {
        let cells: Vec<El> = mine
            .iter()
            .filter(|o| find.is_empty() || found(find, &[&o.name, &title(s, &o.name), &o.description]))
            .map(|o| card(p, format!("own-{}", o.name), &o.name, title(s, &o.name), &o.description, on_line(p, o.bots.len(), total), None))
            .collect();
        let count = cells.len();
        let body = if cells.is_empty() {
            panels::faint(p, if find.is_empty() { t!("discover_skills_none") } else { t!("discover_skills_no_match") })
        } else {
            grid("own-grid", 2, 12.0, cells)
        };
        out.push(section(p, "skills-yours-section", t!("discover_skills_yours"), Some(count), body));
    }
    if k.filter != Filter::Yours {
        for g in &c.skill_groups {
            let cells: Vec<El> = g
                .items
                .iter()
                .filter_map(|name| c.skills.iter().find(|x| &x.name == name))
                .filter(|x| find.is_empty() || found(find, &[&x.name, &x.title, &x.description]))
                .map(|x| {
                    let had = mine.iter().any(|o| o.name == x.name);
                    let end = if had {
                        text(t!("discover_skill_added")).font(type_::LABEL).color(p.success)
                    } else {
                        let name = x.name.clone();
                        button(p, &format!("skill-add-{}", x.name), t!("discover_add"), Variant::Neutral, None, true).on_press(move |s: &mut Host| s.open_skill(&name))
                    };
                    card(p, format!("catalog-{}", x.name), &x.name, x.title.clone(), &x.description, text(g.name.clone()).font(type_::LABEL).color(p.faint), Some(end))
                })
                .collect();
            if !cells.is_empty() {
                out.push(section(p, &format!("skills-group-{}", g.key), &g.name, None, grid(&format!("skills-group-{}-grid", g.key), 2, 12.0, cells)));
            }
        }
    }
    out
}

fn page(s: &Host, p: &Pal, name: &str) -> Vec<El> {
    let k = &s.discover.skills;
    let from_catalog = catalog_skill(s, name);
    let mine = gather(s).into_iter().find(|o| o.name == name);
    let description = from_catalog.map(|x| x.description.clone()).or_else(|| mine.as_ref().map(|o| o.description.clone())).unwrap_or_default();
    let body = from_catalog.map(|x| x.body.clone()).or_else(|| k.text.as_ref().filter(|t| t.name == name).map(|t| t.body.clone()));
    let bots = own_bots(s);
    let on = mine.as_ref().map_or(0, |o| o.bots.len());
    let mut out = vec![
        back(p, "skills-back", t!("discover_back_to_skills"), |s: &mut Host| {
            s.discover.skills.open = None;
            s.discover.skills.text = None;
        }),
        row()
            .key("skill-head")
            .w_full()
            .gap(16.0)
            .center_y()
            .child(mark(p, 56.0))
            .child(
                col()
                    .key("skill-head-words")
                    .grow(1.0)
                    .min_w(0.0)
                    .gap(4.0)
                    .child(text(title(s, name)).font(TextStyle::new(24.0, 600.0)).color(p.text).truncate())
                    .child(text(description).color(p.muted).wrap())
                    .child(on_line(p, on, bots.len())),
            ),
    ];
    let mut chips = row().key("skill-bots").w_full().gap(6.0).flex_wrap();
    if bots.is_empty() {
        chips = chips.child(panels::faint(p, t!("discover_first_add_bot")));
    }
    let busy = s.discover.busy.is_some();
    for bot in bots {
        let known = s.discover.have.get(&bot.id);
        let has = known.is_some_and(|h| h.iter().any(|x| x == name));
        let (bid, bname, skill) = (bot.id.clone(), bot.name.clone(), name.to_owned());
        let chip = row()
            .key(format!("skill-bot-{}", bot.id))
            .role("button")
            .label(if has { t!("discover_skill_take_from", bot = bot.name) } else { t!("discover_add_to", bot = bot.name) })
            .h(34.0)
            .pl(4.0)
            .pr(12.0)
            .gap(6.0)
            .radius(10.0)
            .center_y()
            .fill(if has { p.row_active } else { Color::TRANSPARENT })
            .border(1.0, if has { p.border } else { p.border_muted })
            .hover(shell::soft(p))
            .child(shell::avatar(bot, 24.0))
            .child(text(bot.name.clone()).font(type_::LABEL).color(if has { p.text } else { p.muted }))
            .children(has.then(|| icon(&shell::CHECK, 14.0).color(p.success)));
        // Until a bot's skills are read it may have this one, and giving it would write over its own copy.
        chips = chips.child(if known.is_none() || busy {
            chip
        } else if has {
            chip.on_press(move |s: &mut Host| {
                s.asking = Some(Ask::Yes {
                    title: t!("discover_skill_take_title").into(),
                    words: t!("discover_skill_take_words", bot = bname, skill = skill),
                    yes: t!("discover_skill_take"),
                    then: YesFor::DeleteSkill(bid.clone(), skill.clone()),
                });
            })
        } else {
            chip.on_press(move |s: &mut Host| s.give_skill(&skill, &bid))
        });
    }
    out.push(
        col()
            .key("skill-bots-block")
            .w_full()
            .gap(10.0)
            .child(text(t!("discover_skill_bots")).font(TextStyle::new(15.0, 600.0)).color(p.text))
            .child(text(t!("discover_skill_bots_hint")).font(type_::LABEL).color(p.muted).wrap())
            .child(chips),
    );
    out.push(
        col()
            .key("skill-body-block")
            .w_full()
            .gap(10.0)
            .child(text(t!("discover_detail_instructions")).font(TextStyle::new(15.0, 600.0)).color(p.text))
            .child(match body {
                Some(b) => col().key("skill-body").w_full().px(16.0).py(14.0).radius(12.0).fill(p.layer1).child(text(b).color(p.text).selectable(true).wrap()),
                // Every bot's skills are read and none has it: it was taken from the last one.
                None if mine.is_none() && own_bots(s).iter().all(|b| s.discover.have.contains_key(&b.id)) => panels::faint(p, t!("discover_skill_gone")),
                None => reading(p),
            }),
    );
    out
}

/// The steps of a new skill: several lines, so the box is tall from the start and grows with them.
fn body_field(p: &Pal, value: &TextEdit) -> El {
    let label = t!("discover_skill_body");
    col()
        .key("new-skill-body")
        .w_full()
        .gap(4.0)
        .child(text(label).font(type_::LABEL).color(p.muted))
        .child(
            el().key("new-skill-body-box").w_full().min_h(220.0).px(10.0).py(8.0).radius(6.0).fill(p.layer2).border(1.0, p.border_muted).child(
                text_input(value, type_::BODY)
                    .key("new-skill-body-input")
                    .label(label)
                    .w_full()
                    .min_w(0.0)
                    .color(p.text)
                    .placeholder(label, p.faint)
                    .on_edit(|s: &mut Host| &mut s.discover.skills.body),
            ),
        )
}

fn writing(s: &Host, p: &Pal) -> Vec<El> {
    let k = &s.discover.skills;
    let mut chips = row().key("new-skill-bots").w_full().gap(6.0).flex_wrap();
    let bots = own_bots(s);
    if bots.is_empty() {
        chips = chips.child(panels::faint(p, t!("discover_first_add_bot")));
    }
    for bot in bots {
        let on = k.to.contains(&bot.id);
        let id = bot.id.clone();
        chips = chips.child(
            row()
                .key(format!("new-skill-bot-{}", bot.id))
                .role("button")
                .label(bot.name.clone())
                .h(34.0)
                .pl(4.0)
                .pr(12.0)
                .gap(6.0)
                .radius(10.0)
                .center_y()
                .fill(if on { p.row_active } else { Color::TRANSPARENT })
                .border(1.0, if on { p.border } else { p.border_muted })
                .hover(shell::soft(p))
                .child(shell::avatar(bot, 24.0))
                .child(text(bot.name.clone()).font(type_::LABEL).color(if on { p.text } else { p.muted }))
                .on_press(move |s: &mut Host| {
                    let to = &mut s.discover.skills.to;
                    if let Some(i) = to.iter().position(|x| *x == id) {
                        to.remove(i);
                    } else {
                        to.push(id.clone());
                    }
                }),
        );
    }
    let busy = s.discover.busy.is_some();
    vec![
        back(p, "skills-back", t!("discover_back_to_skills"), |s: &mut Host| s.discover.skills.writing = false),
        heading(p, t!("discover_skills_new_title"), t!("discover_skills_new_sub"), vec![]),
        panels::field(p, "new-skill-name", t!("discover_skill_name"), &k.name, false, |s| &mut s.discover.skills.name),
        text(t!("discover_skill_name_hint")).font(type_::LABEL).color(p.muted).wrap(),
        panels::field(p, "new-skill-description", t!("discover_skill_description"), &k.description, false, |s| &mut s.discover.skills.description),
        body_field(p, &k.body),
        col().key("new-skill-to").w_full().gap(8.0).child(text(t!("discover_which_bot")).font(type_::LABEL).color(p.muted)).child(chips),
        row()
            .key("new-skill-actions")
            .w_full()
            .gap(8.0)
            .child(spacer())
            .child(button(p, "new-skill-cancel", t!("discover_cancel"), Variant::Ghost, None, true).on_press(|s: &mut Host| s.discover.skills.writing = false))
            .child(button(p, "new-skill-save", t!("discover_skill_save"), Variant::Submit, None, !busy).on_press(|s: &mut Host| s.save_new_skill())),
    ]
}

impl Host {
    /// Opens a skill's page, from the list or from a ready-made bot's page; one the catalog does not hold has its
    /// instructions read from a bot that has it.
    pub(crate) fn open_skill(&mut self, name: &str) {
        if self.discover.part != Part::Skills {
            self.discover.part = Part::Skills;
            self.read_own_skills();
        }
        self.discover.skills.writing = false;
        self.discover.skills.open = Some(name.to_owned());
        self.discover.skills.text = None;
        if catalog_skill(self, name).is_some() {
            return;
        }
        let holder = own_bots(self).into_iter().find(|b| self.discover.have.get(&b.id).is_some_and(|h| h.iter().any(|x| x == name))).map(|b| b.id.clone());
        if let Some(bot) = holder {
            self.read_skill_text(bot, name.to_owned());
        }
    }

    fn read_skill_text(&self, bot: String, name: String) {
        let api = self.api.clone();
        self.job(async move { Ok(Loaded::SkillText(api.skill(&bot, &name).await?)) });
    }

    /// Reads the open skill's instructions from `bot` once its skills are read, when the page was opened before any
    /// bot was known to have it.
    pub(crate) fn read_open_skill_from(&self, bot: &str) {
        let k = &self.discover.skills;
        let Some(name) = k.open.as_deref() else { return };
        if k.text.is_some() || catalog_skill(self, name).is_some() {
            return;
        }
        if self.discover.have.get(bot).is_some_and(|h| h.iter().any(|x| x == name)) {
            self.read_skill_text(bot.to_owned(), name.to_owned());
        }
    }

    pub(crate) fn write_skill(&mut self) {
        let k = &mut self.discover.skills;
        k.writing = true;
        k.open = None;
        k.name = TextEdit::new("");
        k.description = TextEdit::new("");
        k.body = TextEdit::new("");
        k.to.clear();
    }

    /// Gives a skill to one bot: the catalog's words, or those of a bot that already has it.
    fn give_skill(&mut self, name: &str, bot: &str) {
        if self.discover.busy.is_some() {
            return;
        }
        let words = match catalog_skill(self, name) {
            Some(k) => Some((k.title.clone(), k.description.clone(), k.body.clone())),
            None => self.discover.skills.text.as_ref().filter(|t| t.name == name).map(|t| (title(self, name), t.description.clone(), t.body.clone())),
        };
        let Some((title, description, body)) = words else { return };
        let bot_name = self.store.bots().iter().find(|b| b.id == bot).map(|b| b.name.clone()).unwrap_or_default();
        self.discover.busy = Some(name.to_owned());
        let (api, bot, name) = (self.api.clone(), bot.to_owned(), name.to_owned());
        self.job(async move {
            Ok(match api.put_skill(&bot, &name, &description, &body).await {
                Ok(_) => Loaded::SkillGiven(t!("discover_skill_given", title = title, bot = bot_name), bot.clone()),
                Err(e) => Loaded::DiscoverFailed(t!("discover_skill_failed", error = format!("{e:#}"))),
            })
        });
    }

    pub(crate) fn skill_given(&mut self, words: String, bot: String) {
        self.discover.busy = None;
        self.say(words, None);
        self.load_skills(bot);
    }

    fn save_new_skill(&mut self) {
        let k = &self.discover.skills;
        let (name, description, body) = (k.name.text.trim().to_owned(), k.description.text.trim().to_owned(), k.body.text.trim().to_owned());
        if !crate::skills::valid_name(&name) {
            self.say(t!("discover_skill_name_bad"), None);
            return;
        }
        if description.is_empty() || body.is_empty() || k.to.is_empty() {
            self.say(t!("discover_skill_incomplete"), None);
            return;
        }
        // Writing replaces a bot's own skill of the same name, so the new one waits until each chosen bot's skills
        // are read and goes to none that already has that name.
        if k.to.iter().any(|bot| !self.discover.have.contains_key(bot)) {
            self.say(t!("discover_skill_reading"), None);
            return;
        }
        if let Some(bot) = k.to.iter().find(|bot| self.discover.have.get(*bot).is_some_and(|h| h.iter().any(|x| *x == name))) {
            let bot = self.store.bots().iter().find(|b| &b.id == bot).map(|b| b.name.clone()).unwrap_or_default();
            self.say(t!("discover_skill_name_taken", bot = bot), None);
            return;
        }
        let to = k.to.clone();
        self.discover.busy = Some(name.clone());
        let api = self.api.clone();
        self.job(async move {
            for bot in &to {
                if let Err(e) = api.put_skill(bot, &name, &description, &body).await {
                    return Ok(Loaded::DiscoverFailed(t!("discover_skill_failed", error = format!("{e:#}"))));
                }
            }
            Ok(Loaded::SkillWritten(SkillText { name, description, body }, to))
        });
    }

    pub(crate) fn skill_written(&mut self, skill: SkillText, to: Vec<String>) {
        self.discover.busy = None;
        self.discover.skills.writing = false;
        for bot in to {
            self.load_skills(bot);
        }
        self.discover.skills.open = Some(skill.name.clone());
        self.discover.skills.text = Some(skill);
    }
}

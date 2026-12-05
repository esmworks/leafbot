//! Keşfet: the ready-made bots, each made the person's bot with one press, and the catalog's skills, each given to
//! one of the person's bots.

use protocol::{Catalog, CatalogSkill, Starter};
use rune::tok::type_;
use rune::{El, TextStyle, col, el, row, spacer, text};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

use crate::botpage::section_title;
use crate::panels::{self, Loaded};
use crate::text::{plural, t};
use crate::{Host, shell};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Tab {
    #[default]
    Starters,
    Skills,
}

#[derive(Default)]
pub struct Discover {
    pub tab: Tab,
    /// The catalog as last read; it does not change while the server runs.
    pub catalog: Option<Catalog>,
    /// The skill whose bots are shown to give it to.
    pub giving: Option<String>,
    /// What is being added now: a starter's id, or a skill's name.
    pub busy: Option<String>,
    /// The names of the skills each of the person's bots has, by bot, as last read; a skill a bot has is not given
    /// again, which would write over its own copy.
    pub have: std::collections::HashMap<String, Vec<String>>,
}

impl Host {
    pub(crate) fn ask_catalog(&self) {
        if self.discover.catalog.is_some() {
            return;
        }
        let api = self.api.clone();
        self.job(async move { Ok(Loaded::Catalog(api.catalog().await?)) });
    }

    fn add_starter(&mut self, starter: &Starter) {
        if self.discover.busy.is_some() {
            return;
        }
        self.discover.busy = Some(starter.id.clone());
        let (api, id) = (self.api.clone(), starter.id.clone());
        let zone = panels::local_zone();
        self.job(async move {
            Ok(match api.add_starter(&id, None, &zone).await {
                Ok(made) => Loaded::StarterAdded(made),
                Err(e) => Loaded::DiscoverFailed(t!("discover_starter_failed", error = format!("{e:#}"))),
            })
        });
    }

    pub(crate) fn starter_added(&mut self, made: protocol::Created) {
        self.discover.busy = None;
        let (name, chat) = (made.bot.name.clone(), made.chat.id.clone());
        self.store.apply(protocol::ServerMsg::Bot { rev: 0, bot: made.bot });
        self.store.apply(protocol::ServerMsg::Chat { rev: 0, chat: made.chat });
        self.select(&chat);
        self.say(t!("discover_starter_added", name = name), None);
    }

    fn give_skill(&mut self, skill: &CatalogSkill, bot: &protocol::Bot) {
        if self.discover.busy.is_some() {
            return;
        }
        self.discover.busy = Some(skill.name.clone());
        let api = self.api.clone();
        let (id, bot_name, title) = (bot.id.clone(), bot.name.clone(), skill.title.clone());
        let (name, description, body) = (skill.name.clone(), skill.description.clone(), skill.body.clone());
        self.job(async move {
            Ok(match api.put_skill(&id, &name, &description, &body).await {
                Ok(_) => Loaded::SkillGiven(t!("discover_skill_given", title = title, bot = bot_name), id.clone()),
                Err(e) => Loaded::DiscoverFailed(t!("discover_skill_failed", error = format!("{e:#}"))),
            })
        });
    }

    pub(crate) fn skill_given(&mut self, words: String, bot: String) {
        self.discover.busy = None;
        self.discover.giving = None;
        self.say(words, None);
        self.load_skills(bot);
    }

    /// Opens or closes the list of bots a skill can be given to; opening reads what each bot has.
    fn toggle_giving(&mut self, name: &str) {
        if self.discover.giving.as_deref() == Some(name) {
            self.discover.giving = None;
            return;
        }
        self.discover.giving = Some(name.to_owned());
        let me = self.me.as_ref().map(|m| m.id.clone());
        let bots: Vec<String> =
            self.store.bots().iter().filter(|b| b.archived != Some(true) && b.owner.as_deref() == me.as_deref()).map(|b| b.id.clone()).collect();
        for bot in bots {
            self.load_skills(bot);
        }
    }

    pub(crate) fn discover_failed(&mut self, why: String) {
        self.discover.busy = None;
        self.say(why, None);
    }
}

pub fn view(s: &Host, p: &Pal) -> Vec<El> {
    let d = &s.discover;
    let tabs = row()
        .key("discover-tabs")
        .gap(8.0)
        .child(panels::choice(p, "discover-starters", t!("discover_tab_starters"), d.tab == Tab::Starters).on_press(|s: &mut Host| s.discover.tab = Tab::Starters))
        .child(panels::choice(p, "discover-skills", t!("discover_tab_skills"), d.tab == Tab::Skills).on_press(|s: &mut Host| s.discover.tab = Tab::Skills));
    let Some(c) = &d.catalog else {
        return vec![tabs, panels::faint(p, t!("discover_reading"))];
    };
    let mut out = vec![tabs];
    match d.tab {
        Tab::Starters => {
            out.push(panels::faint(p, t!("discover_starters_hint")));
            for g in &c.starter_groups {
                out.push(section_title(p, &format!("starter-group-{}", g.key), &g.name));
                let mut list = col().key(format!("starters-{}", g.key)).w_full().gap(8.0);
                for id in &g.items {
                    if let Some(starter) = c.starters.iter().find(|x| &x.id == id) {
                        list = list.child(starter_row(s, p, starter));
                    }
                }
                out.push(list);
            }
        }
        Tab::Skills => {
            out.push(panels::faint(p, t!("discover_skills_hint")));
            for g in &c.skill_groups {
                out.push(section_title(p, &format!("skill-group-{}", g.key), &g.name));
                let mut list = col().key(format!("skills-{}", g.key)).w_full().gap(8.0);
                for name in &g.items {
                    if let Some(skill) = c.skills.iter().find(|x| &x.name == name) {
                        list = list.child(skill_row(s, p, skill));
                    }
                }
                out.push(list);
            }
        }
    }
    out
}

fn card(key: String, p: &Pal) -> El {
    col().key(key).w_full().px(16.0).py(14.0).gap(10.0).radius(16.0).border(1.0, p.border_muted)
}

fn starter_row(s: &Host, p: &Pal, starter: &Starter) -> El {
    let busy = s.discover.busy.as_deref() == Some(starter.id.as_str());
    let mut brings = vec![];
    if !starter.skills.is_empty() {
        brings.push(plural!("discover_brings_skills", starter.skills.len()));
    }
    if !starter.routines.is_empty() {
        brings.push(plural!("discover_brings_routines", starter.routines.len()));
    }
    if starter.manager {
        brings.push(t!("discover_manages").to_owned());
    }
    let initial: String = starter.name.chars().next().map(|c| c.to_uppercase().collect()).unwrap_or_default();
    let taken = starter.clone();
    card(format!("starter-{}", starter.id), p).child(
        row()
            .key("starter-head")
            .w_full()
            .gap(12.0)
            .center_y()
            .child(el().key("starter-face").w(36.0).h(36.0).radius(18.0).fill(p.layer3).center().child(text(initial).font(TextStyle::new(15.0, 600.0)).color(p.text)))
            .child(
                col()
                    .key("starter-words")
                    .grow(1.0)
                    .min_w(0.0)
                    .gap(2.0)
                    .child(text(starter.name.clone()).font(TextStyle::new(15.0, 600.0)).color(p.text).truncate())
                    .child(text(starter.description.clone()).font(TextStyle::new(13.0, 400.0)).color(p.muted).wrap())
                    .children((!brings.is_empty()).then(|| text(brings.join(" · ")).font(type_::LABEL).color(p.faint))),
            )
            .child(
                button(p, &format!("add-starter-{}", starter.id), if busy { t!("discover_adding") } else { t!("discover_add") }, Variant::Neutral, None, s.discover.busy.is_none())
                    .on_press(move |s: &mut Host| s.add_starter(&taken)),
            ),
    )
}

fn skill_row(s: &Host, p: &Pal, skill: &CatalogSkill) -> El {
    let open = s.discover.giving.as_deref() == Some(skill.name.as_str());
    let name = skill.name.clone();
    let mut c = card(format!("skill-{}", skill.name), p).child(
        row()
            .key("skill-head")
            .w_full()
            .gap(12.0)
            .center_y()
            .child(
                col()
                    .key("skill-words")
                    .grow(1.0)
                    .min_w(0.0)
                    .gap(2.0)
                    .child(text(skill.title.clone()).font(TextStyle::new(15.0, 600.0)).color(p.text).truncate())
                    .child(text(skill.description.clone()).font(TextStyle::new(13.0, 400.0)).color(p.muted).wrap()),
            )
            .child(
                button(p, &format!("give-skill-{}", skill.name), if open { t!("discover_cancel") } else { t!("discover_add") }, Variant::Neutral, None, s.discover.busy.is_none())
                    .on_press(move |s: &mut Host| s.toggle_giving(&name)),
            ),
    );
    if open {
        let me = s.me.as_ref().map(|m| m.id.as_str());
        let bots: Vec<&protocol::Bot> = s.store.bots().iter().filter(|b| b.archived != Some(true) && b.owner.as_deref() == me).collect();
        let mut chips = row().key("skill-bots").w_full().gap(6.0).flex_wrap();
        if bots.is_empty() {
            chips = chips.child(panels::faint(p, t!("discover_first_add_bot")));
        }
        for bot in bots {
            let (taken, b) = (skill.clone(), bot.clone());
            let known = s.discover.have.get(&bot.id);
            // Read first: until then the bot may have it, and giving it would write over its own copy.
            let has = known.is_some_and(|have| have.contains(&skill.name));
            if has || known.is_none() {
                chips = chips.child(
                    row()
                        .key(format!("has-{}-{}", skill.name, bot.id))
                        .label(if has { t!("discover_has_label", bot = bot.name) } else { t!("discover_reading_label", bot = bot.name) })
                        .h(32.0)
                        .pl(4.0)
                        .pr(10.0)
                        .gap(6.0)
                        .radius(8.0)
                        .center_y()
                        .border(1.0, p.border_muted)
                        .child(shell::avatar(bot, 24.0))
                        .child(text(if has { t!("discover_has_text", bot = bot.name) } else { t!("discover_reading_text", bot = bot.name) }).font(type_::LABEL).color(p.faint)),
                );
                continue;
            }
            chips = chips.child(
                row()
                    .key(format!("give-{}-{}", skill.name, bot.id))
                    .role("button")
                    .label(t!("discover_add_to", bot = bot.name))
                    .h(32.0)
                    .pl(4.0)
                    .pr(10.0)
                    .gap(6.0)
                    .radius(8.0)
                    .center_y()
                    .border(1.0, p.border_muted)
                    .hover(shell::soft(p))
                    .child(shell::avatar(bot, 24.0))
                    .child(text(bot.name.clone()).font(type_::LABEL).color(p.text))
                    .on_press(move |s: &mut Host| s.give_skill(&taken, &b)),
            );
        }
        c = c.child(text(t!("discover_which_bot")).font(type_::LABEL).color(p.muted)).child(chips).child(spacer());
    }
    c
}

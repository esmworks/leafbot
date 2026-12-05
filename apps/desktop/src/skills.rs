//! The panel's "Beceriler": the skills in the bot's folder, a box that lists them, adds one and removes one, and
//! the panel's "Bot" facts with where the bot sits in the list.

use protocol::{Bot, Skill, SkillSuggestion};
use rune::tok::type_;
use rune::{El, ScrollSpec, TextEdit, TextStyle, Tx, col, el, icon, row, spacer, text};
use rune_kit::{Dialog, Select, SelectAppearance};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

use crate::botpage::{input, labelled};
use crate::panels::Loaded;
use crate::ui::{self, Ask, YesFor};
use crate::{Host, shell};

/// A skill being written in the box.
#[derive(Default)]
pub struct SkillForm {
    pub name: TextEdit,
    pub description: TextEdit,
    pub body: TextEdit,
}

/// A proposal being changed before it is accepted.
#[derive(Default)]
pub struct SuggestionForm {
    pub id: String,
    pub form: SkillForm,
}

/// The server takes lowercase letters and digits joined by hyphens.
fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && !name.starts_with('-')
        && !name.ends_with('-')
        && !name.contains("--")
        && name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

impl Host {
    pub(crate) fn load_skills(&self, bot: String) {
        let api = self.api.clone();
        self.act(async move { Ok(Loaded::Skills(bot.clone(), api.skills(&bot).await?)) });
    }

    pub(crate) fn skills_loaded(&mut self, bot: String, list: Vec<Skill>) {
        self.discover.have.insert(bot.clone(), list.iter().map(|x| x.name.clone()).collect());
        if self.open_bot_id() == Some(bot.as_str()) {
            self.panel_skills = Some((bot, list));
        }
    }

    pub(crate) fn panel_skills_of(&self, bot: &str) -> Option<&[Skill]> {
        self.panel_skills.as_ref().filter(|(b, _)| b == bot).map(|(_, l)| l.as_slice())
    }

    fn save_skill(&mut self) {
        let Some(bot) = self.open_bot_id().map(str::to_owned) else { return };
        let Some(f) = &self.skill_form else { return };
        let (name, description, body) =
            (f.name.text.trim().to_owned(), f.description.text.trim().to_owned(), f.body.text.trim().to_owned());
        if !valid_name(&name) || description.is_empty() || body.is_empty() {
            return;
        }
        self.skill_form = None;
        let api = self.api.clone();
        self.act(async move {
            api.put_skill(&bot, &name, &description, &body).await?;
            Ok(Loaded::Skills(bot.clone(), api.skills(&bot).await?))
        });
    }

    /// Reads the proposals again. Quietly: a server without them has nothing to say.
    pub(crate) fn load_suggestions(&self) {
        let api = self.api.clone();
        self.job(async move {
            Ok(match api.skill_suggestions().await {
                Ok(list) => Loaded::Suggestions(list),
                Err(_) => Loaded::Done,
            })
        });
    }

    /// Accepts a proposal as the bot wrote it, or as the person changed it. The server checks it again; a name the bot
    /// has by now comes back as the note at the bottom, and the proposal stays, with the person's changes still in
    /// the form; the form goes when the proposal leaves the list.
    fn accept_suggestion(&mut self, found: &SkillSuggestion, edited: Option<protocol::AcceptSkillSuggestion>) {
        let (api, id, bot) = (self.api.clone(), found.id.clone(), found.bot.clone());
        let edit = edited.unwrap_or_default();
        self.act(async move {
            api.accept_skill_suggestion(&id, &edit).await?;
            Ok(Loaded::Skills(bot.clone(), api.skills(&bot).await?))
        });
    }

    fn dismiss_suggestion(&mut self, id: String) {
        self.suggestions.retain(|s| s.id != id);
        if self.suggestion_form.as_ref().is_some_and(|f| f.id == id) {
            self.suggestion_form = None;
        }
        let api = self.api.clone();
        self.act(async move {
            api.dismiss_skill_suggestion(&id).await?;
            Ok(Loaded::Done)
        });
    }

    fn change_suggestion(&mut self, found: &SkillSuggestion) {
        let edit = |t: &str| TextEdit::new(t);
        self.suggestion_form = Some(SuggestionForm {
            id: found.id.clone(),
            form: SkillForm { name: edit(&found.name), description: edit(&found.description), body: edit(&found.body) },
        });
    }

    fn save_suggestion(&mut self) {
        let Some(f) = &self.suggestion_form else { return };
        let (name, description, body) =
            (f.form.name.text.trim().to_owned(), f.form.description.text.trim().to_owned(), f.form.body.text.trim().to_owned());
        if !valid_name(&name) || description.is_empty() || body.is_empty() {
            return;
        }
        let Some(found) = self.suggestions.iter().find(|s| s.id == f.id).cloned() else { return };
        let edited = protocol::AcceptSkillSuggestion { name: Some(name), description: Some(description), body: Some(body) };
        self.accept_suggestion(&found, Some(edited));
    }

    pub(crate) fn delete_skill(&self, bot: String, name: String) {
        let api = self.api.clone();
        self.act(async move {
            api.delete_skill(&bot, &name).await?;
            Ok(Loaded::Skills(bot.clone(), api.skills(&bot).await?))
        });
    }
}

/// "Beceriler" in the panel: its count and names; a press opens the box.
pub(crate) fn section(s: &Host, p: &Pal, bot: &Bot) -> Vec<El> {
    let list = s.panel_skills_of(&bot.id);
    let none = list.is_some_and(<[Skill]>::is_empty);
    let action = if none { "Yeni beceri" } else { "Yönet" };
    let head = row()
        .key("skills-head")
        .w_full()
        .center_y()
        .child(text("Beceriler").font(TextStyle::new(14.0, 600.0)).color(p.text))
        .child(spacer())
        .child(
            row()
                .key("skills-manage")
                .role("button")
                .label(action)
                .h(32.0)
                .px(10.0)
                .gap(6.0)
                .radius(16.0)
                .center_y()
                .hover(p.layer2)
                .children(none.then(|| icon(&shell::PLUS, 16.0).color(p.text)))
                .child(text(action).font(TextStyle::new(14.0, 500.0)).color(p.text))
                .on_press_tx(move |s: &mut Host, tx: &mut Tx| {
                    s.skills_open = true;
                    if none {
                        s.skill_form = Some(SkillForm::default());
                        tx.focus("skill-name-input", false);
                    }
                }),
        );
    let body = match list {
        None => text("Okunuyor…").font(TextStyle::new(14.0, 400.0)).color(p.muted),
        Some([]) => card(p, "skills-none").child(
            text("Henüz beceri yok. Beceriler bota bir iş türünü nasıl yapacağını öğretir.")
                .font(TextStyle::new(14.0, 400.0))
                .color(p.muted)
                .wrap(),
        ),
        Some(list) => {
            let names = list.iter().map(|x| x.name.as_str()).collect::<Vec<_>>().join(", ");
            card(p, "skills-summary")
                .role("button")
                .label("Becerileri aç")
                .hover(p.layer2)
                .child(
                    row()
                        .key("skills-line")
                        .w_full()
                        .gap(10.0)
                        .center_y()
                        .child(icon(&shell::SPARKLES, 16.0).color(p.muted))
                        .child(
                            col()
                                .key("skills-words")
                                .grow(1.0)
                                .min_w(0.0)
                                .child(
                                    text(format!("{} beceri", list.len()))
                                        .font(TextStyle::new(14.0, 500.0))
                                        .color(p.text),
                                )
                                .child(text(names).font(TextStyle::new(13.0, 400.0)).color(p.muted).truncate()),
                        ),
                )
                .on_press(|s: &mut Host| s.skills_open = true)
        }
    };
    let mut out = vec![el().key("skills-gap").h(8.0), head, body];
    let waiting = s.suggestions.iter().filter(|x| x.bot == bot.id).count();
    if waiting > 0 {
        out.push(
            card(p, "skills-proposed")
                .role("button")
                .label("Önerilen becerileri aç")
                .hover(p.layer2)
                .child(
                    row()
                        .key("skills-proposed-line")
                        .w_full()
                        .gap(10.0)
                        .center_y()
                        .child(icon(&shell::SPARKLES, 16.0).color(p.text))
                        .child(
                            text(format!("{waiting} beceri önerisi senin kararını bekliyor"))
                                .font(TextStyle::new(14.0, 500.0))
                                .color(p.text)
                                .grow(1.0)
                                .wrap(),
                        ),
                )
                .on_press(|s: &mut Host| s.skills_open = true),
        );
    }
    out
}

fn card(p: &Pal, key: &str) -> El {
    col().key(key.to_owned()).w_full().px(16.0).py(12.0).radius(16.0).fill(shell::soft(p))
}

/// The box of the bot's skills: each with a delete, and a form for a new one.
pub(crate) fn dialog(s: &Host, p: &Pal) {
    if !s.skills_open {
        return;
    }
    let Some(bot) = s.open_bot_id().and_then(|id| s.store.bots().iter().find(|b| b.id == id)) else { return };
    let mut body = col().key("skills-body").w_full().px(20.0).pb(20.0).gap(12.0).child(
        text("Bot bir işe girişirken bu becerilerin açıklamalarına bakar; uyanı kullanır.")
            .font(type_::LABEL)
            .color(p.muted)
            .wrap(),
    );
    for found in s.suggestions.iter().filter(|x| x.bot == bot.id) {
        body = body.child(suggestion(s, p, found));
    }
    match s.panel_skills_of(&bot.id) {
        None => body = body.child(text("Okunuyor…").color(p.muted)),
        Some([]) if s.skill_form.is_none() => body = body.child(text("Henüz beceri yok.").color(p.muted)),
        Some(list) => {
            for skill in list {
                let (bot_id, name) = (bot.id.clone(), skill.name.clone());
                body = body.child(
                    row()
                        .key(format!("skill-{}", skill.name))
                        .w_full()
                        .gap(12.0)
                        .items_start()
                        .child(
                            el().key("skill-mark")
                                .w(32.0)
                                .h(32.0)
                                .radius(10.0)
                                .fill(shell::soft(p))
                                .center()
                                .child(icon(&shell::SPARKLES, 16.0).color(p.text)),
                        )
                        .child(
                            col()
                                .key("skill-words")
                                .grow(1.0)
                                .min_w(0.0)
                                .gap(2.0)
                                .child(text(skill.name.clone()).font(TextStyle::new(14.0, 500.0)).color(p.text))
                                .child(
                                    text(skill.description.clone())
                                        .font(TextStyle::new(13.0, 400.0))
                                        .color(p.muted)
                                        .wrap()
                                        .max_lines(2),
                                ),
                        )
                        .child(
                            el().key("skill-delete")
                                .role("button")
                                .label("Beceriyi sil")
                                .w(32.0)
                                .h(32.0)
                                .radius(16.0)
                                .center()
                                .hover(shell::soft(p))
                                .child(icon(&shell::TRASH, 16.0).color(p.muted))
                                .on_press(move |s: &mut Host| {
                                    s.asking = Some(Ask::Yes {
                                        title: "Beceriyi sil".into(),
                                        words: format!("\"{name}\" becerisi botun klasöründen silinsin mi?"),
                                        yes: "Sil",
                                        then: YesFor::DeleteSkill(bot_id.clone(), name.clone()),
                                    });
                                }),
                        ),
                );
            }
        }
    }
    body = match &s.skill_form {
        Some(f) => body.child(form(p, f)),
        None => body.child(row().key("skill-new-row").w_full().child(spacer()).child(
            button(p, "skill-new", "Yeni beceri", Variant::Neutral, None, true).on_press_tx(
                |s: &mut Host, tx: &mut Tx| {
                    s.skill_form = Some(SkillForm::default());
                    tx.focus("skill-name-input", false);
                },
            ),
        )),
    };
    let dialog = Dialog::new("skills", format!("{} becerileri", bot.name))
        .open(true)
        .fit()
        .width(512.0)
        .on_close(|s: &mut Host| {
            s.skills_open = false;
            s.skill_form = None;
            s.suggestion_form = None;
        })
        .child(body);
    ui::mount(p, |k, layer| dialog.build(k, layer));
}

/// A skill the bot proposed: all of its text, and the answers. Nothing is in the bot's folder until it is accepted.
fn suggestion(s: &Host, p: &Pal, found: &SkillSuggestion) -> El {
    let key = |what: &str| format!("proposal-{what}-{}", found.id);
    let mut c = col()
        .key(key("card"))
        .w_full()
        .px(16.0)
        .py(14.0)
        .gap(10.0)
        .radius(16.0)
        .border(1.0, p.border_muted)
        .child(text("Bot bu beceriyi öneriyor").font(type_::LABEL).color(p.muted));
    match s.suggestion_form.as_ref().filter(|f| f.id == found.id) {
        Some(edit) => c = c.child(proposal_form(p, found, edit)),
        None => {
            let (accept, change, dismiss) = (found.clone(), found.clone(), found.id.clone());
            c = c
                .child(text(found.name.clone()).font(TextStyle::new(14.0, 600.0)).color(p.text).wrap())
                .child(text(found.description.clone()).font(TextStyle::new(13.0, 400.0)).color(p.muted).wrap())
                // The whole text, which scrolls in its box when it is long.
                .child(
                    col()
                        .key(key("body-box"))
                        .w_full()
                        .h(180.0)
                        .px(12.0)
                        .py(9.0)
                        .radius(12.0)
                        .fill(p.layer1)
                        .border(1.0, p.border)
                        .scroll(ScrollSpec { stick_bottom: false })
                        .child(text(found.body.clone()).font(TextStyle::new(13.0, 400.0)).color(p.text).wrap()),
                )
                .child(
                    row()
                        .key(key("actions"))
                        .w_full()
                        .gap(8.0)
                        .child(spacer())
                        .child(
                            button(p, &key("dismiss"), "Yoksay", Variant::Ghost, None, true)
                                .on_press(move |s: &mut Host| s.dismiss_suggestion(dismiss.clone())),
                        )
                        .child(
                            button(p, &key("edit"), "Düzenle", Variant::Neutral, None, true)
                                .on_press_tx(move |s: &mut Host, tx: &mut Tx| {
                                    s.change_suggestion(&change);
                                    tx.focus("proposal-name-input", false);
                                }),
                        )
                        .child(
                            button(p, &key("accept"), "Kabul et", Variant::Submit, None, true)
                                .on_press(move |s: &mut Host| s.accept_suggestion(&accept, None)),
                        ),
                );
        }
    }
    c
}

fn proposal_fields(s: &mut Host) -> &mut SkillForm {
    &mut s.suggestion_form.get_or_insert_with(Default::default).form
}

/// The proposal's fields, to change before it is accepted.
fn proposal_form(p: &Pal, found: &SkillSuggestion, edit: &SuggestionForm) -> El {
    let f = &edit.form;
    let name = f.name.text.trim();
    let ready = valid_name(name) && !f.description.text.trim().is_empty() && !f.body.text.trim().is_empty();
    let hint = (!name.is_empty() && !valid_name(name)).then_some("Küçük harf, rakam ve tire; ör. haftalik-rapor");
    let id = found.id.clone();
    col()
        .key("proposal-form")
        .w_full()
        .gap(12.0)
        .child(labelled(p, "proposal-name", "Ad", hint).child(input(p, "proposal-name", "Ad", "haftalik-rapor", &f.name, false, |s| &mut proposal_fields(s).name)))
        .child(labelled(p, "proposal-description", "Ne zaman kullanılır", None).child(input(
            p,
            "proposal-description",
            "Ne zaman kullanılır",
            "Haftalık rapor istendiğinde",
            &f.description,
            false,
            |s| &mut proposal_fields(s).description,
        )))
        .child(labelled(p, "proposal-body", "Nasıl yapılır", None).child(input(
            p,
            "proposal-body",
            "Nasıl yapılır",
            "Adım adım ne yapacağını yazın.",
            &f.body,
            true,
            |s| &mut proposal_fields(s).body,
        )))
        .child(
            row()
                .key("proposal-form-actions")
                .w_full()
                .gap(8.0)
                .child(spacer())
                .child(button(p, "proposal-cancel", "Vazgeç", Variant::Ghost, None, true).on_press(|s: &mut Host| s.suggestion_form = None))
                .child(
                    button(p, &format!("proposal-save-{id}"), "Kaydet ve ekle", Variant::Submit, None, ready)
                        .on_press(|s: &mut Host| s.save_suggestion()),
                ),
        )
}

fn form(p: &Pal, f: &SkillForm) -> El {
    let name = f.name.text.trim();
    let ready = valid_name(name) && !f.description.text.trim().is_empty() && !f.body.text.trim().is_empty();
    let hint = (!name.is_empty() && !valid_name(name)).then_some("Küçük harf, rakam ve tire; ör. haftalik-rapor");
    col()
        .key("skill-form")
        .w_full()
        .gap(12.0)
        .pt(8.0)
        .border_sides([1.0, 0.0, 0.0, 0.0], p.border_muted)
        .child(labelled(p, "skill-name", "Ad", hint).child(input(
            p,
            "skill-name",
            "Ad",
            "haftalik-rapor",
            &f.name,
            false,
            |s| &mut s.skill_form.get_or_insert_with(Default::default).name,
        )))
        .child(labelled(p, "skill-description", "Ne zaman kullanılır", None).child(input(
            p,
            "skill-description",
            "Ne zaman kullanılır",
            "Haftalık rapor istendiğinde",
            &f.description,
            false,
            |s| &mut s.skill_form.get_or_insert_with(Default::default).description,
        )))
        .child(labelled(p, "skill-body", "Nasıl yapılır", None).child(input(
            p,
            "skill-body",
            "Nasıl yapılır",
            "Adım adım ne yapacağını yazın.",
            &f.body,
            true,
            |s| &mut s.skill_form.get_or_insert_with(Default::default).body,
        )))
        .child(
            row()
                .key("skill-form-actions")
                .w_full()
                .gap(8.0)
                .child(spacer())
                .child(
                    button(p, "skill-cancel", "Vazgeç", Variant::Ghost, None, true)
                        .on_press(|s: &mut Host| s.skill_form = None),
                )
                .child(
                    button(p, "skill-save", "Kaydet", Variant::Submit, None, ready)
                        .on_press(|s: &mut Host| s.save_skill()),
                ),
        )
}

/// "Bot": where the bot sits in the list, for a bot of the person's own.
pub(crate) fn facts(s: &Host, p: &Pal, bot: &Bot) -> Vec<El> {
    let me = s.me.as_ref().map(|m| m.id.as_str());
    if !bot.owner.as_deref().is_none_or(|o| Some(o) == me) {
        return Vec::new();
    }
    let groups = s.store.groups();
    let mut options = vec!["Özel".to_owned()];
    options.extend(groups.iter().map(|g| g.name.clone()));
    let current =
        bot.group.as_deref().and_then(|g| groups.iter().find(|x| x.id == g)).map_or("Özel", |g| g.name.as_str());
    let id = bot.id.clone();
    let select = Select::new("panel-place", &options)
        .label("Yer")
        .current(Some(current))
        .appearance(SelectAppearance::Field)
        .width(180.0)
        .menu_width(200.0)
        .open(s.place_open)
        .on_toggle(|s: &mut Host| s.place_open = !s.place_open)
        .on_close(|s: &mut Host| s.place_open = false)
        .on_choose(move |s: &mut Host, chosen: &str, _: &mut Tx| {
            s.place_open = false;
            let to = s.store.groups().iter().find(|g| g.name == chosen).map(|g| g.id.clone());
            s.move_to(id.clone(), to);
        });
    let mut trigger = None;
    ui::mount(p, |k, layer| trigger = Some(select.build(k, layer)));
    vec![
        el().key("facts-gap").h(8.0),
        text("Bot").font(TextStyle::new(14.0, 600.0)).color(p.text),
        row()
            .key("fact-place")
            .w_full()
            .h(44.0)
            .gap(10.0)
            .center_y()
            .child(icon(&shell::MAP_PIN, 16.0).color(p.muted))
            .child(text("Yer").font(TextStyle::new(14.0, 400.0)).color(p.text).grow(1.0))
            .children(trigger),
    ]
}

#[cfg(test)]
mod tests {
    use super::valid_name;

    #[test]
    fn a_skill_name_is_lowercase_words_joined_by_single_hyphens() {
        assert!(valid_name("haftalik-rapor2"));
        for bad in ["", "Rapor", "rapor--x", "-rapor", "rapor-", "rapor x", "çay"] {
            assert!(!valid_name(bad), "{bad}");
        }
    }
}

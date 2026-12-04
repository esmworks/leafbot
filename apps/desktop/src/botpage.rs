//! A bot's page: its face, name and place, instructions, engine and model, who it is shared with and its advanced
//! settings, then for a bot that exists its routines and notes. The same page with nothing written makes a bot.
//! A change waits for Save (or Create), so a half-written instruction never reaches the bot.

use crate::panels::{self, BotPanel, Loaded, Screen};
use crate::{Host, Incoming, shell};
use protocol::{Bot, ShareLevel};
use rune::tok::type_;
use rune::{Color, El, Icon, ScrollSpec, TextEdit, TextStyle, col, el, icon, row, spacer, text, text_input};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

const PAGE_W: f32 = 672.0;
/// The server keeps an avatar of at most this many characters, and a group name of at most this many.
const AVATAR_MAX: usize = 16;
const GROUP_MAX: usize = 60;

/// The engines a new bot can be made on; none is the server's default.
const ENGINES: [(&str, Option<&str>); 3] = [("Varsayılan", None), ("Claude", Some("claude")), ("Pi", Some("pi"))];

fn engine_name(engine: Option<&str>) -> &str {
    match engine {
        Some("claude") | None => "Claude",
        Some("pi") => "Pi",
        Some("script") => "Betik",
        Some(other) => other,
    }
}

/// What the avatar becomes: the emoji written, else the face picked, else nothing.
fn avatar_value(f: &BotPanel) -> String {
    let emoji = f.emoji.text.trim();
    if !emoji.is_empty() {
        return emoji.to_owned();
    }
    f.face.as_ref().map(|id| format!("object:{id}")).unwrap_or_default()
}

fn filled(text: &str) -> Option<String> {
    Some(text.trim().to_owned()).filter(|t| !t.is_empty())
}

impl Host {
    /// Opens the page empty, to make a bot.
    pub(crate) fn open_new_bot(&mut self) {
        self.mark_seen();
        self.bot_panel = BotPanel { face: Some("circle".into()), ..Default::default() };
        self.screen = Screen::NewBot;
        self.account_menu = false;
        self.chats_menu = false;
        self.said = None;
    }

    /// Back to the chat that was open; one of a bot that is gone or archived gives way to another bot's.
    fn leave_page(&mut self) {
        self.said = None;
        let shown = self.open_bot_id().and_then(|id| self.store.bots().iter().find(|b| b.id == id));
        if shown.is_some_and(|b| b.archived != Some(true)) {
            self.screen = Screen::Chat;
            return;
        }
        let next = self.store.bots().iter().find(|b| b.archived != Some(true)).map(|b| b.id.clone());
        match next {
            Some(bot) => self.open_bot_chat(&bot),
            None => {
                self.screen = Screen::Chat;
                self.chat = None;
            }
        }
    }

    /// Makes the bot written on the page, or sends what was changed of the one it shows.
    fn save_page(&mut self) {
        let f = &self.bot_panel;
        if f.busy {
            return;
        }
        let Some(name) = filled(&f.name.text) else {
            self.said = Some("Botun bir adı olmalı.".into());
            return;
        };
        let avatar = avatar_value(f);
        if avatar.chars().count() > AVATAR_MAX {
            self.said = Some(format!("Simge en çok {AVATAR_MAX} karakter olabilir."));
            return;
        }
        let new_group = filled(&f.new_group.text);
        if new_group.as_ref().is_some_and(|g| g.chars().count() > GROUP_MAX) {
            self.said = Some(format!("Klasör adı en çok {GROUP_MAX} karakter olabilir."));
            return;
        }
        let (model, instructions) = (f.model.text.trim().to_owned(), f.instructions.text.trim().to_owned());
        let (group, manager, api) = (f.group.clone(), f.manager, self.api.clone());

        if self.screen == Screen::NewBot {
            let new = protocol::CreateBot {
                name,
                group,
                avatar: filled(&avatar),
                instructions: filled(&instructions),
                model: filled(&model),
                engine: f.engine.clone(),
            };
            self.bot_panel.busy = true;
            self.said = None;
            self.spawn(async move {
                let mut new = new;
                if let Some(folder) = new_group {
                    match api.new_group(&folder).await {
                        Ok(g) => new.group = Some(g.id),
                        Err(e) => return Some(Incoming::Panel(Loaded::Said(format!("Klasör açılamadı: {e:#}")))),
                    }
                }
                let mut made = match api.create_bot(&new).await {
                    Ok(made) => made,
                    Err(e) => return Some(Incoming::Panel(Loaded::Said(format!("Bot oluşturulamadı: {e:#}")))),
                };
                // A bot is made without the manager mark; it is given right after.
                let mut warning = None;
                if manager {
                    let change = protocol::UpdateBot { manager: Some(true), ..Default::default() };
                    match api.update_bot(&made.bot.id, &change).await {
                        Ok(bot) => made.bot = bot,
                        Err(e) => warning = Some(format!("Bot oluşturuldu, ama yönetici yapılamadı: {e:#}")),
                    }
                }
                Some(Incoming::Made(made, warning))
            });
            return;
        }

        let Some(bot) = self.store.bots().iter().find(|b| b.id == f.bot) else { return };
        // Only what was changed is sent, so a field another device changed meanwhile is not written back.
        let changed = |now: &str, before: Option<&str>| Some(now.to_owned()).filter(|v| v != before.unwrap_or(""));
        let mut change = protocol::UpdateBot {
            name: changed(&name, Some(&bot.name)),
            avatar: changed(&avatar, bot.avatar.as_deref()),
            model: changed(&model, bot.model.as_deref()),
            instructions: changed(&instructions, bot.instructions.as_deref()),
            group: changed(group.as_deref().unwrap_or(""), bot.group.as_deref()),
            manager: (manager != (bot.manager == Some(true))).then_some(manager),
            ..Default::default()
        };
        if change == protocol::UpdateBot::default() && new_group.is_none() {
            self.said = Some("Değişen bir şey yok.".into());
            return;
        }
        let id = bot.id.clone();
        self.bot_panel.busy = true;
        self.job(async move {
            if let Some(folder) = new_group {
                change.group = Some(api.new_group(&folder).await?.id);
            }
            Ok(Loaded::Saved(api.update_bot(&id, &change).await?))
        });
    }

    /// Takes a saved bot back into the page, so its next save starts from what the server keeps.
    pub(crate) fn saved(&mut self, bot: Bot) {
        self.bot_panel.busy = false;
        if self.bot_panel.bot == bot.id {
            self.bot_panel.group = bot.group.clone();
            self.bot_panel.new_group = TextEdit::new("");
            self.bot_panel.manager = bot.manager == Some(true);
        }
        self.store.apply(protocol::ServerMsg::Bot { rev: 0, bot });
        self.said = Some("Kaydedildi.".into());
    }

    fn archive_bot(&self) {
        let (api, id) = (self.api.clone(), self.bot_panel.bot.clone());
        let change = protocol::UpdateBot { archived: Some(true), ..Default::default() };
        self.job(async move { Ok(Loaded::Archived(api.update_bot(&id, &change).await?)) });
    }

    /// An archived bot leaves the list, and its page gives way to another bot's chat.
    pub(crate) fn archived(&mut self, bot: Bot) {
        let (id, name) = (bot.id.clone(), bot.name.clone());
        self.store.apply(protocol::ServerMsg::Bot { rev: 0, bot });
        if self.screen == Screen::Bot(id) {
            self.leave_page();
        }
        self.notes.push(format!("{name} arşivlendi. Ayarlar → Gruplar'dan geri getirilir."));
    }

    /// Brings an archived bot back into the list.
    pub(crate) fn restore_bot(&self, id: String) {
        let api = self.api.clone();
        let change = protocol::UpdateBot { archived: Some(false), ..Default::default() };
        self.job(async move {
            let bot = api.update_bot(&id, &change).await?;
            Ok(Loaded::Said(format!("{} geri getirildi.", bot.name)))
        });
    }
}

// ---------------------------------------------------------------------------------------------------------------
// The page

pub fn view(s: &Host, p: &Pal) -> El {
    let f = &s.bot_panel;
    let creating = s.screen == Screen::NewBot;
    let bot = s.store.bots().iter().find(|b| b.id == f.bot);
    if !creating && bot.is_none() {
        return page(s, p, header(p, "Bot".into(), None, None), vec![panels::faint(p, "Bu bot artık yok.")]);
    }
    let me = s.me.as_ref().map(|m| m.id.as_str());
    let mine = bot.is_none_or(|b| b.owner.as_deref().is_none_or(|o| Some(o) == me));
    let editable = mine
        || bot.is_some_and(|b| {
            b.shares
                .iter()
                .any(|sh| sh.level == ShareLevel::Edit && (sh.person.is_none() || sh.person.as_deref() == me))
        });

    let heading = match bot {
        Some(b) if !creating => format!("{} ayarları", b.name),
        _ => filled(&f.name.text).unwrap_or_else(|| "Yeni bot".into()),
    };
    let archive = (!creating && mine).then(|| {
        row()
            .key("bot-archive")
            .role("button")
            .label("Arşivle")
            .h(36.0)
            .px(12.0)
            .gap(6.0)
            .radius(18.0)
            .center_y()
            .hover(shell::soft(p))
            .child(icon(&shell::ARCHIVE, 16.0).color(p.muted))
            .child(text("Arşivle").font(TextStyle::new(14.0, 500.0)).color(p.muted))
            .on_press(|s: &mut Host| s.archive_bot())
    });
    let save = editable.then(|| {
        button(p, "bot-save", if creating { "Oluştur" } else { "Kaydet" }, Variant::Submit, None, !f.busy)
            .on_press(|s: &mut Host| s.save_page())
    });

    let mut sections = Vec::new();
    if !editable {
        sections.push(note(p, "note-readonly", "Bu bot sizinle paylaşıldı; ayarlarını yalnızca sahibi değiştirir."));
    }
    sections.push(face_card(p, f));
    let place = mine.then(|| place(s, p, f));
    sections.push(
        row()
            .key("name-place")
            .w_full()
            .gap(16.0)
            .items_start()
            .child(labelled(p, "name", "Ad", None).w(0.0).grow(1.0).min_w(0.0).child(input(
                p,
                "bot-name",
                "Ad",
                "Örn. Kâtip",
                &f.name,
                false,
                |s| &mut s.bot_panel.name,
            )))
            .children(place),
    );
    sections.push(labelled(p, "instructions", "Talimatlar", None).child(input(
        p,
        "bot-instructions",
        "Talimatlar",
        "Botun nasıl davranacağını, neye dikkat edeceğini yazın.",
        &f.instructions,
        true,
        |s| &mut s.bot_panel.instructions,
    )));
    sections.push(engine_and_model(p, f, creating));
    if mine && !creating {
        sections.push(shares(s, p));
    }
    if mine {
        sections.push(advanced(p, f));
    }
    if !creating {
        sections.push(section_title(p, "t-routines", "Rutinler"));
        sections.extend(routines(s, p));
        sections.push(section_title(p, "t-notes", "Hafıza"));
        sections.extend(panels::notes(s, p, Some(&f.bot)));
    }
    page(s, p, header(p, heading, archive, save), sections)
}

fn header(p: &Pal, heading: String, archive: Option<El>, save: Option<El>) -> El {
    row()
        .key("bot-page-header")
        .w_full()
        .h(56.0)
        .px(12.0)
        .gap(8.0)
        .center_y()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border_muted)
        .window_drag()
        .child(round(p, "bot-back", &shell::CHEVRON_LEFT, "Geri").on_press(|s: &mut Host| s.leave_page()))
        .child(text(heading).font(TextStyle::new(16.0, 600.0)).color(p.text).truncate().shrink().min_w(0.0).grow(1.0))
        .children(archive)
        .children(save)
}

fn page(s: &Host, p: &Pal, header: El, sections: Vec<El>) -> El {
    let mut body = col().key("bot-page-body").w_full().max_w(PAGE_W).px(24.0).py(24.0).gap(20.0);
    if let Some(said) = &s.said {
        body = body.child(note(p, "said", said));
    }
    col().key("stage").grow(1.0).min_w(0.0).h_full().fill(p.bg_base).child(header).child(
        el().key("bot-page-scroll")
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .scroll(ScrollSpec { stick_bottom: false })
            .child(col().key("bot-page-center").w_full().items_center().child(body.children(sections))),
    )
}

fn round(p: &Pal, key: &str, what: &'static Icon, label: &str) -> El {
    el().key(key.to_owned())
        .role("button")
        .label(label.to_owned())
        .w(36.0)
        .h(36.0)
        .radius(18.0)
        .center()
        .hover(shell::soft(p))
        .child(icon(what, 20.0).color(p.text))
}

fn note(p: &Pal, key: &str, words: &str) -> El {
    el().key(key.to_owned())
        .w_full()
        .px(16.0)
        .py(12.0)
        .radius(16.0)
        .fill(shell::soft(p))
        .child(text(words.to_owned()).color(p.text).wrap())
}

fn section_title(p: &Pal, key: &str, words: &str) -> El {
    el().key(key.to_owned()).pt(8.0).child(text(words.to_owned()).font(TextStyle::new(16.0, 600.0)).color(p.text))
}

/// A field's label, and under it whatever the field is.
fn labelled(p: &Pal, key: &str, label: &str, hint: Option<&str>) -> El {
    let mut c = col()
        .key(key.to_owned())
        .w_full()
        .gap(6.0)
        .child(text(label.to_owned()).font(TextStyle::new(13.0, 500.0)).color(p.text));
    if let Some(hint) = hint {
        c = c.child(text(hint.to_owned()).font(type_::LABEL).color(p.muted).wrap());
    }
    c
}

fn input(
    p: &Pal,
    key: &str,
    label: &str,
    placeholder: &str,
    value: &TextEdit,
    lines: bool,
    get: fn(&mut Host) -> &mut TextEdit,
) -> El {
    let mut field = text_input(value, type_::BODY)
        .key(format!("{key}-input"))
        .label(label.to_owned())
        .color(p.text)
        .placeholder(placeholder, p.faint)
        .on_edit(get);
    if !lines {
        field = field.single_line();
    }
    let mut boxed = el()
        .key(format!("{key}-box"))
        .w_full()
        .px(12.0)
        .py(9.0)
        .radius(12.0)
        .fill(p.layer1)
        .border(1.0, p.border)
        .child(field.grow(1.0));
    if lines {
        boxed = boxed.min_h(120.0);
    }
    boxed
}

/// The face as it will look, beside the faces to pick from and an emoji to write instead.
fn face_card(p: &Pal, f: &BotPanel) -> El {
    let preview = Bot { id: f.bot.clone(), avatar: filled(&avatar_value(f)), ..Default::default() };
    let color = shell::bot_color(&preview);
    let emoji_on = !f.emoji.text.trim().is_empty();
    let mut grid = row().key("faces").w_full().flex_wrap().gaps(6.0, 6.0);
    for id in shell::face_ids() {
        let on = !emoji_on && f.face.as_deref() == Some(id);
        grid = grid.child(
            el().key(format!("face-{id}"))
                .role("button")
                .label(format!("Şekil: {id}"))
                .w(48.0)
                .h(48.0)
                .radius(12.0)
                .center()
                .fill(if on { shell::soft(p) } else { Color::TRANSPARENT })
                .border(if on { 2.0 } else { 0.0 }, p.border)
                .hover(shell::soft(p))
                .child(icon(shell::face_icon(id), 36.0).color(color))
                .on_press(move |s: &mut Host| {
                    s.bot_panel.face = Some(id.to_owned());
                    s.bot_panel.emoji = TextEdit::new("");
                }),
        );
    }
    let emoji = el()
        .key("emoji")
        .w(180.0)
        .child(input(p, "bot-emoji", "Emoji", "ya da emoji", &f.emoji, false, |s| &mut s.bot_panel.emoji));
    row()
        .key("face-card")
        .w_full()
        .padding(16.0)
        .gap(16.0)
        .radius(24.0)
        .fill(shell::soft(p))
        .child(el().key("face-preview").w(136.0).h(136.0).center().child(shell::avatar(&preview, 96.0)))
        .child(col().key("face-pick").grow(1.0).min_w(0.0).gap(12.0).child(grid).child(emoji))
}

/// Where the bot sits in the list: a group, none, or a new one written here.
fn place(s: &Host, p: &Pal, f: &BotPanel) -> El {
    let mut pills = row().key("places").w_full().flex_wrap().gaps(6.0, 6.0).child(
        panels::choice(p, "place-none", "Özel", f.group.is_none()).on_press(|s: &mut Host| s.bot_panel.group = None),
    );
    for g in s.store.groups() {
        let id = g.id.clone();
        pills = pills.child(
            panels::choice(p, &format!("place-{}", g.id), &g.name, f.group.as_deref() == Some(g.id.as_str()))
                .on_press(move |s: &mut Host| s.bot_panel.group = Some(id.clone())),
        );
    }
    labelled(p, "place", "Yer", None).w(0.0).grow(1.0).min_w(0.0).child(pills).child(input(
        p,
        "bot-folder",
        "Yeni klasör",
        "ya da yeni klasör adı",
        &f.new_group,
        false,
        |s| &mut s.bot_panel.new_group,
    ))
}

/// What runs the bot, chosen when it is made, and its model.
fn engine_and_model(p: &Pal, f: &BotPanel, creating: bool) -> El {
    let engine = if creating {
        let mut pills = row().key("engines").w_full().flex_wrap().gaps(6.0, 6.0);
        for (label, id) in ENGINES {
            pills = pills.child(
                panels::choice(p, &format!("engine-{label}"), label, f.engine.as_deref() == id)
                    .on_press(move |s: &mut Host| s.bot_panel.engine = id.map(str::to_owned)),
            );
        }
        labelled(p, "engine", "Bağlantı", None).child(pills)
    } else {
        labelled(p, "engine", "Bağlantı", None).child(
            el().key("engine-box")
                .w_full()
                .px(12.0)
                .py(9.0)
                .radius(12.0)
                .border(1.0, p.border_muted)
                .child(text(engine_name(f.engine.as_deref())).color(p.muted)),
        )
    };
    let hint = if f.engine.as_deref() == Some("pi") {
        "Sağlayıcısıyla birlikte: openrouter/moonshotai/kimi-k2"
    } else {
        "Boşsa bağlantının varsayılanı"
    };
    let model = labelled(p, "model", "Model", None)
        .child(input(p, "bot-model", "Model", "Varsayılan", &f.model, false, |s| &mut s.bot_panel.model))
        .child(text(hint).font(type_::LABEL).color(p.muted));
    row()
        .key("engine-model")
        .w_full()
        .gap(16.0)
        .items_start()
        .child(engine.w(0.0).grow(1.0).min_w(0.0))
        .child(model.w(0.0).grow(1.0).min_w(0.0))
}

/// Who else may use the bot: everyone, or each person on the server.
fn shares(s: &Host, p: &Pal) -> El {
    let me = s.me.as_ref().map(|m| m.id.as_str());
    let mut people: Vec<(Option<String>, String)> = vec![(None, "Herkes".into())];
    people.extend(s.people.iter().filter(|x| Some(x.id.as_str()) != me).map(|x| (Some(x.id.clone()), x.name.clone())));
    let alone = people.len() == 1;
    let mut card = col().key("shares").w_full().px(16.0).py(8.0).radius(16.0).fill(shell::soft(p));
    for (person, name) in people {
        let level = s.share_level(person.as_deref());
        let key = person.clone().unwrap_or_else(|| "all".into());
        let mut r = panels::line(format!("share-{key}")).child(text(name).color(p.text).grow(1.0));
        for (label, want) in [("Yok", None), ("Konuşma", Some(ShareLevel::Talk)), ("Düzenleme", Some(ShareLevel::Edit))]
        {
            let who = person.clone();
            r = r.child(
                panels::choice(p, &format!("share-{key}-{label}"), label, level == want)
                    .on_press(move |s: &mut Host| s.set_share(who.clone(), want)),
            );
        }
        card = card.child(r);
    }
    let hint = alone.then_some("Sunucuda sizden başka kimse yok; herkesle paylaşmak sonra gelenleri de kapsar.");
    labelled(p, "sharing", "Paylaşım", hint).child(card)
}

/// Settings most bots leave alone, folded away until asked for.
fn advanced(p: &Pal, f: &BotPanel) -> El {
    let toggle = row()
        .key("advanced-toggle")
        .role("button")
        .label("Gelişmiş ayarlar")
        .w_full()
        .py(4.0)
        .gap(12.0)
        .center_y()
        .child(
            col()
                .key("advanced-words")
                .grow(1.0)
                .min_w(0.0)
                .gap(2.0)
                .child(text("Gelişmiş ayarlar").font(TextStyle::new(14.0, 500.0)).color(p.text))
                .child(text("Yönetici bot").font(type_::LABEL).color(p.muted)),
        )
        .child(icon(&shell::CHEVRON_DOWN, 16.0).color(p.muted).rotate(if f.advanced {
            std::f32::consts::PI
        } else {
            0.0
        }))
        .on_press(|s: &mut Host| s.bot_panel.advanced = !s.bot_panel.advanced);
    let mut out = col().key("advanced").w_full().gap(12.0).child(toggle);
    if f.advanced {
        out = out.child(
            row()
                .key("manager")
                .role("switch")
                .label("Yönetici bot")
                .w_full()
                .px(16.0)
                .py(12.0)
                .gap(16.0)
                .radius(16.0)
                .center_y()
                .fill(shell::soft(p))
                .child(
                    col()
                        .key("manager-words")
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(2.0)
                        .child(text("Yönetici bot").font(TextStyle::new(14.0, 500.0)).color(p.text))
                        .child(
                            text("Öbür botlarınızla yaptığınız sohbetleri okuyabilir.")
                                .font(type_::LABEL)
                                .color(p.muted)
                                .wrap(),
                        ),
                )
                .child(shell::switch(p, "manager-switch", f.manager))
                .on_press(|s: &mut Host| s.bot_panel.manager = !s.bot_panel.manager),
        );
    }
    out
}

/// The bot's routines, each on or off, run now or deleted, then one to add, daily at a time.
fn routines(s: &Host, p: &Pal) -> Vec<El> {
    let f = &s.bot_panel;
    let mut out = Vec::new();
    let list: Vec<&protocol::Routine> = s.store.routines().iter().filter(|r| r.bot == f.bot).collect();
    let mut card = col().key("routines").w_full().px(16.0).py(8.0).radius(16.0).fill(shell::soft(p));
    if list.is_empty() {
        card = card.child(panels::line("routines-none".into()).child(panels::faint(p, "Rutin yok.")));
    }
    for r in list {
        let (a, b, c) = (r.id.clone(), r.id.clone(), r.id.clone());
        let when = format!("{} · {}", panels::schedule_words(&r.schedule), r.timezone);
        card = card.child(
            panels::line(format!("routine-{}", r.id))
                .child(
                    col()
                        .key("routine-text")
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(2.0)
                        .child(text(r.name.clone()).color(p.text))
                        .child(text(when).font(type_::LABEL).color(p.faint)),
                )
                .child(
                    button(p, &format!("routine-run-{}", r.id), "Şimdi çalıştır", Variant::Neutral, None, true)
                        .on_press(move |s: &mut Host| s.routine(b.clone(), "run")),
                )
                .child(
                    button(p, &format!("routine-del-{}", r.id), "Sil", Variant::GhostMuted, None, true)
                        .on_press(move |s: &mut Host| s.routine(c.clone(), "delete")),
                )
                .child(
                    shell::switch(p, &format!("routine-on-{}", r.id), r.enabled)
                        .on_press(move |s: &mut Host| s.routine(a.clone(), "toggle")),
                ),
        );
    }
    out.push(card);
    out.push(panels::faint(p, format!("Yeni rutin, her gün bu saatte ({}):", panels::local_zone())));
    out.push(
        row()
            .key("routine-name-time")
            .w_full()
            .gap(16.0)
            .items_start()
            .child(labelled(p, "routine-name", "Ad", None).w(0.0).grow(1.0).min_w(0.0).child(input(
                p,
                "routine-name",
                "Rutinin adı",
                "Örn. Sabah özeti",
                &f.routine_name,
                false,
                |s| &mut s.bot_panel.routine_name,
            )))
            .child(labelled(p, "routine-time", "Saat", None).w(140.0).child(input(
                p,
                "routine-time",
                "Saat",
                "09:00",
                &f.routine_time,
                false,
                |s| &mut s.bot_panel.routine_time,
            ))),
    );
    out.push(labelled(p, "routine-prompt", "Ne yapsın", None).child(input(
        p,
        "routine-prompt",
        "Ne yapsın",
        "Örn. Bugünün takvimini ve gelen önemli e-postaları özetle.",
        &f.routine_prompt,
        true,
        |s| &mut s.bot_panel.routine_prompt,
    )));
    out.push(row().key("routine-new").w_full().child(spacer()).child(
        button(p, "routine-add", "Rutini ekle", Variant::Neutral, None, true).on_press(|s: &mut Host| s.add_routine()),
    ));
    out
}

#[cfg(test)]
mod tests {
    use super::{BotPanel, avatar_value};
    use rune::TextEdit;

    #[test]
    fn an_emoji_written_wins_over_the_face_picked_and_neither_leaves_no_avatar() {
        let mut f = BotPanel { face: Some("star".into()), ..Default::default() };
        assert_eq!(avatar_value(&f), "object:star");
        f.emoji = TextEdit::new(" 🦊 ");
        assert_eq!(avatar_value(&f), "🦊");
        f = BotPanel::default();
        assert_eq!(avatar_value(&f), "");
    }
}

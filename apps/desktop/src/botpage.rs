//! A bot's page: its face, name and place, instructions, engine and model, who it is shared with and its advanced
//! settings, then for a bot that exists its routines and notes. The same page with nothing written makes a bot.
//! A change waits for Save (or Create), so a half-written instruction never reaches the bot.

use crate::panels::{self, BotPanel, Loaded, Screen};
use crate::ui::{self, Ask, YesFor};
use crate::{Host, Incoming, shell};
use protocol::{Bot, ShareLevel};
use rune::tok::type_;
use rune::{Color, El, Icon, ScrollSpec, TextEdit, TextStyle, Tx, col, el, icon, row, spacer, text, text_input};
use rune_kit::{SegmentedControl, Select, SelectAppearance};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

const PAGE_W: f32 = 672.0;
/// The server keeps an avatar, a group name and a description of at most these many characters; a drawn face's
/// name (`object:watering-can`) may run longer than an emoji.
const AVATAR_MAX: usize = 16;
const FACE_MAX: usize = 32;
const GROUP_MAX: usize = 60;
const DESCRIPTION_MAX: usize = 500;

/// The engines a new bot can be made on; none is the server's default.
const ENGINES: [(&str, Option<&str>); 4] = [("Varsayılan", None), ("Claude", Some("claude")), ("Codex", Some("codex")), ("Codezal", Some("codezal"))];

fn engine_name(engine: Option<&str>) -> &str {
    match engine {
        Some("claude") | None => "Claude",
        Some("codezal") => "Codezal",
        Some("codex") => "Codex",
        Some("script") => "Betik",
        Some(other) => protocol::agent_name(other).unwrap_or(other),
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

/// Why the page cannot be sent as it is, in the words shown to the person.
fn check(f: &BotPanel) -> Result<(), String> {
    if filled(&f.name.text).is_none() {
        return Err("Botun bir adı olmalı.".into());
    }
    let avatar = avatar_value(f);
    let max = if avatar.starts_with("object:") { FACE_MAX } else { AVATAR_MAX };
    if avatar.chars().count() > max {
        return Err(format!("Simge en çok {max} karakter olabilir."));
    }
    if f.description.text.trim().chars().count() > DESCRIPTION_MAX {
        return Err(format!("Kısa açıklama en çok {DESCRIPTION_MAX} karakter olabilir."));
    }
    if f.new_group.text.trim().chars().count() > GROUP_MAX {
        return Err(format!("Klasör adı en çok {GROUP_MAX} karakter olabilir."));
    }
    Ok(())
}

/// A new bot as the page has it; a folder still to be made is put in once it is.
fn create_for(f: &BotPanel) -> protocol::CreateBot {
    protocol::CreateBot {
        name: f.name.text.trim().to_owned(),
        group: f.group.clone(),
        avatar: filled(&avatar_value(f)),
        color: f.color.clone(),
        description: filled(&f.description.text),
        instructions: filled(&f.instructions.text),
        model: filled(&f.model.text),
        engine: f.engine.clone(),
    }
}

/// What the page changed of `bot`. Only that is sent, so a field another device changed meanwhile is not written
/// back. The place and the manager mark are the owner's alone: the server refuses them from anyone else.
fn update_for(f: &BotPanel, bot: &Bot, mine: bool) -> protocol::UpdateBot {
    let changed = |now: &str, before: Option<&str>| Some(now.trim().to_owned()).filter(|v| v != before.unwrap_or(""));
    protocol::UpdateBot {
        name: changed(&f.name.text, Some(&bot.name)),
        avatar: changed(&avatar_value(f), bot.avatar.as_deref()),
        color: changed(f.color.as_deref().unwrap_or(""), bot.color.as_deref()),
        description: changed(&f.description.text, bot.description.as_deref()),
        model: changed(&f.model.text, bot.model.as_deref()),
        instructions: changed(&f.instructions.text, bot.instructions.as_deref()),
        group: changed(f.group.as_deref().unwrap_or(""), bot.group.as_deref()).filter(|_| mine),
        manager: (f.manager != (bot.manager == Some(true)) && mine).then_some(f.manager),
        browser: (f.browser != (bot.browser == Some(true)) && mine).then_some(f.browser),
        computer: (f.computer != (bot.computer == Some(true)) && mine).then_some(f.computer),
        computer_image: changed(&f.computer_image.text, bot.computer_image.as_deref()).filter(|_| mine),
        ..Default::default()
    }
}

impl Host {
    /// Opens the page empty, to make a bot.
    pub(crate) fn open_new_bot(&mut self) {
        self.mark_seen();
        self.bot_panel =
            BotPanel { face: Some("circle".into()), color: Some(shell::COLORS[0].into()), ..Default::default() };
        self.screen = Screen::NewBot;
        self.read_agents();
        self.account_menu = false;
        self.chats_menu = false;
        self.model_menu = None;
        self.said = None;
    }

    /// Something written on the page has not been saved yet.
    fn page_dirty(&self) -> bool {
        let f = &self.bot_panel;
        if !f.new_group.text.trim().is_empty() {
            return true;
        }
        if self.screen == Screen::NewBot {
            return [&f.name, &f.description, &f.instructions, &f.model, &f.emoji]
                .iter()
                .any(|t| !t.text.trim().is_empty());
        }
        let Some(bot) = self.store.bots().iter().find(|b| b.id == f.bot) else { return false };
        let me = self.me.as_ref().map(|m| m.id.as_str());
        let mine = bot.owner.as_deref().is_none_or(|o| Some(o) == me);
        update_for(f, bot, mine) != protocol::UpdateBot::default()
    }

    /// Back to the chat that was open; unsaved changes are asked about first.
    pub(crate) fn leave_page(&mut self) {
        if self.page_dirty() {
            self.asking = Some(Ask::Yes {
                title: "Değişiklikler kaydedilmedi".into(),
                words: "Kaydedilmemiş değişiklikler silinsin mi?".into(),
                yes: "Sil",
                then: YesFor::LeaveBot,
            });
            return;
        }
        self.left_page();
    }

    /// Back to the chat that was open; one of a bot that is gone or archived gives way to another bot's.
    pub(crate) fn left_page(&mut self) {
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
        if let Err(why) = check(f) {
            self.said = Some(why);
            return;
        }
        let (new_group, api) = (filled(&f.new_group.text), self.api.clone());

        if self.screen == Screen::NewBot {
            let (mut new, manager) = (create_for(f), f.manager);
            self.bot_panel.busy = true;
            self.said = None;
            self.spawn(async move {
                let mut folder = None;
                if let Some(name) = new_group {
                    match api.new_group(&name).await {
                        Ok(g) => folder = Some(g.id),
                        Err(e) => {
                            return Some(Incoming::Panel(Loaded::Refused(format!("Klasör açılamadı: {e:#}"), None)));
                        }
                    }
                    new.group = folder.clone();
                }
                let mut made = match api.create_bot(&new).await {
                    Ok(made) => made,
                    Err(e) => {
                        return Some(Incoming::Panel(Loaded::Refused(format!("Bot oluşturulamadı: {e:#}"), folder)));
                    }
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
        let me = self.me.as_ref().map(|m| m.id.as_str());
        let mine = bot.owner.as_deref().is_none_or(|o| Some(o) == me);
        let mut change = update_for(f, bot, mine);
        let new_group = new_group.filter(|_| mine);
        if change == protocol::UpdateBot::default() && new_group.is_none() {
            self.said = Some("Değişen bir şey yok.".into());
            return;
        }
        let id = bot.id.clone();
        self.bot_panel.busy = true;
        self.spawn(async move {
            let mut folder = None;
            if let Some(name) = new_group {
                match api.new_group(&name).await {
                    Ok(g) => folder = Some(g.id),
                    Err(e) => return Some(Incoming::Panel(Loaded::Refused(format!("Klasör açılamadı: {e:#}"), None))),
                }
                change.group = folder.clone();
            }
            Some(Incoming::Panel(match api.update_bot(&id, &change).await {
                Ok(bot) => Loaded::Saved(bot),
                Err(e) => Loaded::Refused(format!("Kaydedilmedi: {e:#}"), folder),
            }))
        });
    }

    /// A save or a making the server refused: the button works again, and a folder it already made is the one
    /// picked, so trying again does not make a second.
    pub(crate) fn refused(&mut self, why: String, folder: Option<String>) {
        self.bot_panel.busy = false;
        if let Some(id) = folder {
            self.bot_panel.group = Some(id);
            self.bot_panel.new_group = TextEdit::new("");
        }
        self.said = Some(why);
    }

    /// Takes a saved bot back into the page, so its next save starts from what the server keeps.
    pub(crate) fn saved(&mut self, bot: Bot) {
        self.bot_panel.busy = false;
        if self.bot_panel.bot == bot.id {
            self.bot_panel.group = bot.group.clone();
            self.bot_panel.new_group = TextEdit::new("");
            self.bot_panel.manager = bot.manager == Some(true);
            self.bot_panel.browser = bot.browser == Some(true);
            self.bot_panel.computer = bot.computer == Some(true);
            self.bot_panel.computer_image = TextEdit::new(bot.computer_image.as_deref().unwrap_or(""));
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
            self.left_page();
        }
        self.notes.push(format!("{name} arşivlendi. Ayarlar → Alanlar ve klasörler bölümünden geri getirilir."));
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
    let is_archived = bot.is_some_and(|b| b.archived == Some(true));
    let archive_label = if is_archived { "Geri getir" } else { "Arşivle" };
    let archive = (!creating && mine).then(|| {
        row()
            .key("bot-archive")
            .role("button")
            .label(archive_label)
            .h(36.0)
            .px(12.0)
            .gap(6.0)
            .radius(18.0)
            .center_y()
            .hover(shell::soft(p))
            .child(icon(&shell::ARCHIVE, 16.0).color(p.muted))
            .child(text(archive_label).font(TextStyle::new(14.0, 500.0)).color(p.muted))
            .on_press(move |s: &mut Host| {
                if is_archived {
                    s.restore_bot(s.bot_panel.bot.clone());
                } else {
                    s.archive_bot();
                }
            })
    });
    let save = editable.then(|| {
        button(p, "bot-save", if creating { "Oluştur" } else { "Kaydet" }, Variant::Submit, None, !f.busy)
            .on_press(|s: &mut Host| s.save_page())
    });

    let mut sections = Vec::new();
    if !editable {
        sections.push(note(
            p,
            "note-readonly",
            "Bu botla konuşabilirsiniz ama ayarlarını değiştiremezsiniz. Değişiklik için botun sahibine ya da \
             sunucuyu yönetenlere başvurun.",
        ));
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
    sections.push(labelled(p, "description", "Kısa açıklama", None).child(input(
        p,
        "bot-description",
        "Kısa açıklama",
        "Ne iş yapar?",
        &f.description,
        false,
        |s| &mut s.bot_panel.description,
    )));
    sections.push(labelled(p, "instructions", "Talimatlar", None).child(input(
        p,
        "bot-instructions",
        "Talimatlar",
        "Botun nasıl davranacağını, neye dikkat edeceğini yazın.",
        &f.instructions,
        true,
        |s| &mut s.bot_panel.instructions,
    )));
    sections.push(engine_and_model(p, f, creating, s.settings.agents.as_deref().unwrap_or_default()));
    if mine && !creating {
        sections.push(shares(s, p));
    }
    if mine {
        sections.push(advanced(p, f));
    }
    if mine && !creating {
        sections.push(browser_section(p, f));
        sections.push(computer_section(p, f));
        if let Some(bot) = s.store.bots().iter().find(|b| b.id == f.bot) {
            sections.push(approvals_section(p, f, bot));
        }
    }
    if !creating && let Some(l) = &f.limits {
        sections.push(limits(p, f, l));
    }
    if !creating && let Some(link) = &f.telegram {
        sections.push(crate::telegram::section(p, f, link.as_ref()));
    }
    for app in crate::chatapps::App::ALL {
        if !creating && let Some(link) = &f.app(app).link {
            sections.push(crate::chatapps::section(p, f, app, link.as_ref()));
        }
    }
    if !creating {
        sections.push(section_title(p, "t-routines", "Rutinler"));
        sections.extend(routines(s, p));
        if let Some(list) = &f.follow_ups {
            sections.push(follow_ups(p, list));
        }
        if let Some(list) = &f.tables {
            sections.push(crate::tables::section(p, f, list));
        }
        sections.push(section_title(p, "t-notes", "Hafıza"));
        sections.extend(panels::notes(s, p, Some(&f.bot)));
    }
    page(s, p, header(p, heading, archive, save), sections)
}

fn header(p: &Pal, heading: String, archive: Option<El>, save: Option<El>) -> El {
    row()
        .key("bot-page-header")
        .w_full()
        .h(shell::TOP_ROW)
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

pub(crate) fn page(s: &Host, p: &Pal, header: El, sections: Vec<El>) -> El {
    let mut body = col().key("bot-page-body").w_full().max_w(PAGE_W).px(24.0).py(24.0).gap(20.0);
    if let Some(said) = &s.said {
        body = body.child(note(p, "said", said));
    }
    // The scroll box is a column: a plain box lays its child out as a row, which stretches the page to the viewport's
    // height, so the page spills over it and the box finds nothing to scroll.
    col().key("stage").grow(1.0).min_w(0.0).h_full().fill(p.bg_base).child(header).child(
        col().key("bot-page-scroll")
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .scroll(ScrollSpec { stick_bottom: false })
            .child(col().key("bot-page-center").w_full().items_center().child(body.children(sections))),
    )
}

pub(crate) fn round(p: &Pal, key: &str, what: &'static Icon, label: &str) -> El {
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

pub(crate) fn note(p: &Pal, key: &str, words: &str) -> El {
    el().key(key.to_owned())
        .w_full()
        .px(16.0)
        .py(12.0)
        .radius(16.0)
        .fill(shell::soft(p))
        .child(text(words.to_owned()).color(p.text).wrap())
}

pub(crate) fn section_title(p: &Pal, key: &str, words: &str) -> El {
    el().key(key.to_owned()).pt(8.0).child(text(words.to_owned()).font(TextStyle::new(16.0, 600.0)).color(p.text))
}

/// The bot's daily and monthly spending limits, with what it spent today and this month, in all its chats. A
/// section of its own, titled like the routines and the notes under it.
fn limits(p: &Pal, f: &BotPanel, l: &protocol::Limits) -> El {
    let spent = |label: &str, s: &protocol::Spend| match s.limit_usd {
        Some(limit) => format!("{label} {} / {}", crate::usage::dollars(s.cost_usd), crate::usage::dollars(limit)),
        None => format!("{label} {}", crate::usage::dollars(s.cost_usd)),
    };
    col()
    .key("limits")
    .w_full()
    .gap(6.0)
    .child(section_title(p, "t-limits", "Harcama sınırı"))
    .child(
        text("Sınıra ulaşınca bot yeni iş başlatmaz; süren iş biter. Boş ya da 0 sınır yok demektir.")
            .font(type_::LABEL)
            .color(p.muted)
            .wrap(),
    )
    .child(text(format!("{} · {}", spent("Bugün", &l.today), spent("bu ay", &l.month))).font(type_::LABEL).color(p.muted))
    .child(
        row()
            .key("limit-fields")
            .w_full()
            .gap(8.0)
            .child(el().key("limit-day").grow(1.0).child(panels::field(p, "limit-day", "Günlük ($)", &f.limit_day, false, |s| &mut s.bot_panel.limit_day)))
            .child(el().key("limit-month").grow(1.0).child(panels::field(p, "limit-month", "Aylık ($)", &f.limit_month, false, |s| &mut s.bot_panel.limit_month)))
            .child(
                el().key("limit-save").self_end().child(
                    session_view::dock::button(p, "limit-save", "Kaydet", session_view::dock::Variant::Neutral, None, true)
                        .on_press(|s: &mut Host| s.save_bot_limits()),
                ),
            ),
    )
}

/// A field's label, and under it whatever the field is.
pub(crate) fn labelled(p: &Pal, key: &str, label: &str, hint: Option<&str>) -> El {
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

pub(crate) fn input(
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

/// The face as it will look, beside three ways to give it one: a drawn face and a colour, a picture, or a
/// description to draw one from.
fn face_card(p: &Pal, f: &BotPanel) -> El {
    let preview =
        Bot { id: f.bot.clone(), avatar: filled(&avatar_value(f)), color: f.color.clone(), ..Default::default() };
    let color = shell::bot_color(&preview);
    let tabs = SegmentedControl::new(&["Avatar", "Karşıya yükle", "Anlat"], Some(f.avatar_tab))
        .label("Avatar")
        .as_tabs()
        .fit()
        .on_pick(|s: &mut Host, i, _: &mut Tx| s.bot_panel.avatar_tab = i)
        .build(ui::kit(p));
    let body = match f.avatar_tab {
        0 => faces(p, f, color),
        // Pictures and drawn-from-words faces need the server to keep an image, which it does not yet.
        1 => col()
            .key("upload")
            .w_full()
            .gap(8.0)
            .child(text("Görsel 256×256 boyutuna küçültülür.").font(type_::LABEL).color(p.muted).wrap())
            .child(panels::faint(p, "Bu sunucu henüz bot görseli saklamıyor; şimdilik bir şekil seçin.")),
        _ => col()
            .key("describe")
            .w_full()
            .gap(8.0)
            .child(panels::faint(p, "Bu sunucu henüz bot görseli saklamıyor; şimdilik bir şekil seçin.")),
    };
    row()
        .key("face-card")
        .w_full()
        .padding(16.0)
        .gap(16.0)
        .radius(24.0)
        .fill(shell::soft(p))
        .child(el().key("face-preview").w(144.0).min_h(128.0).center().child(shell::avatar(&preview, 96.0)))
        .child(col().key("face-pick").grow(1.0).min_w(0.0).gap(12.0).child(tabs).child(body))
}

/// The drawn faces, seven to a row, then the colours.
fn faces(p: &Pal, f: &BotPanel, color: Color) -> El {
    const PER_ROW: usize = 7;
    const TILE: f32 = 54.0;
    let ids: Vec<&'static str> = shell::face_ids().collect();
    let mut grid = col().key("faces").w_full().gap(6.0);
    for (r, chunk) in ids.chunks(PER_ROW).enumerate() {
        let mut line = row().key(format!("faces-{r}")).gap(6.0);
        for &id in chunk {
            let on = f.emoji.text.trim().is_empty() && f.face.as_deref() == Some(id);
            line = line.child(
                el().key(format!("face-{id}"))
                    .role("button")
                    .label(format!("Şekil: {id}"))
                    .w(TILE)
                    .h(TILE)
                    .radius(12.0)
                    .center()
                    .fill(if on { shell::soft(p) } else { Color::TRANSPARENT })
                    .border(if on { 2.0 } else { 0.0 }, p.border)
                    .hover(shell::soft(p))
                    .child(icon(shell::face_icon(id), TILE - 12.0).color(color))
                    .on_press(move |s: &mut Host| {
                        s.bot_panel.face = Some(id.to_owned());
                        s.bot_panel.emoji = TextEdit::new("");
                    }),
            );
        }
        grid = grid.child(line);
    }
    let mut colors = row().key("colors").w_full().flex_wrap().gaps(8.0, 8.0);
    for c in shell::COLORS {
        let on = f.color.as_deref().is_some_and(|x| x.eq_ignore_ascii_case(c));
        colors = colors.child(
            el().key(format!("color-{c}"))
                .role("button")
                .label(c.to_owned())
                .w(32.0)
                .h(32.0)
                .radius(16.0)
                .center()
                .border(2.0, if on { p.text } else { Color::TRANSPARENT })
                .child(el().key("dot").w(28.0).h(28.0).radius(14.0).fill(rune::color::hex(c).unwrap_or(Color::WHITE)))
                .on_press(move |s: &mut Host| s.bot_panel.color = Some(c.to_owned())),
        );
    }
    col().key("faces-tab").w_full().gap(12.0).child(grid).child(colors)
}

/// Where the bot sits in the list: a group or none, picked from a list, or a new one written under it.
fn place(s: &Host, p: &Pal, f: &BotPanel) -> El {
    let groups = s.store.groups();
    let mut options = vec!["Özel".to_owned()];
    options.extend(groups.iter().map(|g| g.name.clone()));
    let current =
        f.group.as_deref().and_then(|g| groups.iter().find(|x| x.id == g)).map_or("Özel", |g| g.name.as_str());
    let select = Select::new("bot-place", &options)
        .label("Yer")
        .current(Some(current))
        .appearance(SelectAppearance::Field)
        .width(304.0)
        .menu_width(304.0)
        .open(f.place_open)
        .on_toggle(|s: &mut Host| s.bot_panel.place_open = !s.bot_panel.place_open)
        .on_close(|s: &mut Host| s.bot_panel.place_open = false)
        .on_choose(|s: &mut Host, chosen: &str, _: &mut Tx| {
            s.bot_panel.place_open = false;
            s.bot_panel.group = s.store.groups().iter().find(|g| g.name == chosen).map(|g| g.id.clone());
        });
    let mut trigger = el();
    ui::mount(p, |k, layer| trigger = select.build(k, layer));
    labelled(p, "place", "Yer", None).w(0.0).grow(1.0).min_w(0.0).child(trigger).child(input(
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
fn engine_and_model(p: &Pal, f: &BotPanel, creating: bool, agents: &[protocol::AgentInfo]) -> El {
    let engine = if creating {
        let mut pills = row().key("engines").w_full().flex_wrap().gaps(6.0, 6.0);
        for (label, id) in ENGINES {
            pills = pills.child(
                panels::choice(p, &format!("engine-{label}"), label, f.engine.as_deref() == id)
                    .on_press(move |s: &mut Host| s.bot_panel.engine = id.map(str::to_owned)),
            );
        }
        // The other coding agents, each marked when the server does not have it; one it lacks cannot be picked.
        for agent in agents {
            let id = agent.id.clone();
            let label = if agent.installed { agent.name.clone() } else { format!("{} (kurulu değil)", agent.name) };
            let pill = panels::choice(p, &format!("engine-{}", agent.id), &label, f.engine.as_deref() == Some(agent.id.as_str()));
            pills = pills.child(if agent.installed { pill.on_press(move |s: &mut Host| s.bot_panel.engine = Some(id.clone())) } else { pill });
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
    let hint = if f.engine.as_deref() == Some("codezal") {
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

/// Who else may use the bot: everyone first, then each person, who either follows everyone or has a level of
/// their own.
fn shares(s: &Host, p: &Pal) -> El {
    let me = s.me.as_ref().map(|m| m.id.as_str());
    let owner_id = s.store.bots().iter().find(|b| b.id == s.bot_panel.bot).and_then(|b| b.owner.as_deref()).or(me);
    let owner = s
        .people
        .iter()
        .find(|x| Some(x.id.as_str()) == owner_id)
        .map(|x| x.name.clone())
        .or_else(|| s.me.as_ref().map(|m| m.name.clone()))
        .unwrap_or_default();
    let others: Vec<&protocol::PersonInfo> = s.people.iter().filter(|x| Some(x.id.as_str()) != me).collect();
    let mut list = col().key("shares").w_full().radius(16.0).border(1.0, p.border);
    list = list.child(share_row(s, p, None, "Herkes", None));
    for x in &others {
        list = list.child(el().key(format!("share-rule-{}", x.id)).w_full().h(1.0).fill(p.border));
        list = list.child(share_row(s, p, Some(x.id.clone()), &x.name, Some(person_face(p, &x.name))));
    }
    let mut out = col()
        .key("sharing")
        .w_full()
        .gap(8.0)
        .child(text("Paylaşım").font(TextStyle::new(16.0, 600.0)).color(p.text))
        .child(
            text(format!(
                "Botun sahibi: {owner}. Konuşabilen herkesin sohbetleri kendine aittir; değiştirebilenler \
                 ayarlarına, notlarına ve işlerine de erişir."
            ))
            .font(type_::LABEL)
            .color(p.muted)
            .wrap(),
        )
        .child(list);
    if others.is_empty() {
        out =
            out.child(panels::faint(p, "Paylaşılacak başka kişi yok; Ayarlar > Kişiler bölümünden kişi eklenebilir."));
    }
    out
}

/// One row of the share list: who, and a list of what they may do.
fn share_row(s: &Host, p: &Pal, person: Option<String>, name: &str, face: Option<El>) -> El {
    let key = person.clone().unwrap_or_else(|| "all".into());
    let levels: [(&str, Option<ShareLevel>); 3] = if person.is_none() {
        [("Göremez", None), ("Konuşabilir", Some(ShareLevel::Talk)), ("Değiştirebilir", Some(ShareLevel::Edit))]
    } else {
        [("Herkesle aynı", None), ("Konuşabilir", Some(ShareLevel::Talk)), ("Değiştirebilir", Some(ShareLevel::Edit))]
    };
    let level = s.share_level(person.as_deref());
    let current = levels.iter().find(|(_, l)| *l == level).map_or(levels[0].0, |(w, _)| *w);
    let options: Vec<String> = levels.iter().map(|(w, _)| (*w).to_owned()).collect();
    let open = s.bot_panel.share_open.as_deref() == Some(key.as_str());
    let (toggle_key, who) = (key.clone(), person.clone());
    let select = Select::new(format!("share-{key}"), &options)
        .label(format!("{name}: paylaşım"))
        .current(Some(current))
        .width(176.0)
        .menu_width(176.0)
        .open(open)
        .on_toggle(move |s: &mut Host| {
            let now = s.bot_panel.share_open.as_deref() == Some(toggle_key.as_str());
            s.bot_panel.share_open = (!now).then(|| toggle_key.clone());
        })
        .on_close(|s: &mut Host| s.bot_panel.share_open = None)
        .on_choose(move |s: &mut Host, chosen: &str, _: &mut Tx| {
            s.bot_panel.share_open = None;
            let want = levels.iter().find(|(w, _)| *w == chosen).and_then(|(_, l)| *l);
            s.set_share(who.clone(), want);
        });
    let mut trigger = el();
    ui::mount(p, |k, layer| trigger = select.build(k, layer));
    row()
        .key(format!("share-row-{key}"))
        .w_full()
        .min_h(52.0)
        .px(16.0)
        .py(8.0)
        .gap(12.0)
        .center_y()
        .children(face)
        .child(text(name.to_owned()).color(p.text).truncate().grow(1.0).min_w(0.0))
        .child(trigger)
}

/// A person's initials in a small circle.
fn person_face(p: &Pal, name: &str) -> El {
    let initials: String =
        name.split_whitespace().filter_map(|w| w.chars().next()).take(2).collect::<String>().to_uppercase();
    el().key("person-face")
        .w(28.0)
        .h(28.0)
        .radius(14.0)
        .fill(p.layer3)
        .center()
        .child(text(initials).font(TextStyle::new(11.0, 600.0)).color(p.text))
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

/// The bot's own browser: the owner's switch, and whether this server can run one (which program, or why not).
fn browser_section(p: &Pal, f: &BotPanel) -> El {
    let (line, color) = match &f.browser_status {
        None => (String::new(), p.muted),
        Some(st) if st.available => (format!("Kullanılacak program: {}", st.binary.as_deref().unwrap_or("")), p.muted),
        Some(st) => (format!("Tarayıcı kullanılamıyor: {}", st.reason.as_deref().unwrap_or("")), p.danger),
    };
    let mut words = col()
        .key("browser-words")
        .grow(1.0)
        .min_w(0.0)
        .gap(2.0)
        .child(text("Bot kendi tarayıcısını kullansın").font(TextStyle::new(14.0, 500.0)).color(p.text))
        .child(
            text("Bot sayfaları açar, okur, tıklar ve yazar; girişleri bu bota özel kalır. Başsız çalışır, ekranda pencere açmaz.")
                .font(type_::LABEL)
                .color(p.muted)
                .wrap(),
        );
    if !line.is_empty() {
        words = words.child(text(line).key("browser-status").font(type_::LABEL).color(color).wrap());
    }
    col().key("browser").w_full().gap(6.0).child(section_title(p, "t-browser", "Tarayıcı")).child(
        row()
            .key("browser-row")
            .role("switch")
            .label("Tarayıcı")
            .w_full()
            .px(16.0)
            .py(12.0)
            .gap(16.0)
            .radius(16.0)
            .center_y()
            .fill(shell::soft(p))
            .child(words)
            .child(shell::switch(p, "browser-switch", f.browser))
            .on_press(|s: &mut Host| s.bot_panel.browser = !s.bot_panel.browser),
    )
}

/// Which approval list a rule belongs to.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum Rules {
    Allow,
    Ask,
}

/// What the bot's rules become when `rule` is added to or removed from one list; none when nothing changes.
pub(crate) fn rules_after(bot: &Bot, which: Rules, rule: &str, add: bool) -> Option<Vec<String>> {
    let rule = rule.trim();
    let mut list = match which {
        Rules::Allow => bot.allow_rules.clone(),
        Rules::Ask => bot.ask_rules.clone(),
    };
    let before = list.len();
    if add {
        if rule.is_empty() || list.iter().any(|r| r == rule) {
            return None;
        }
        list.push(rule.to_owned());
    } else {
        list.retain(|r| r != rule);
    }
    (add || list.len() != before).then_some(list)
}

/// What the bot may do without asking and what it always asks about. The switch and each rule are sent at once: a
/// permission is not something to leave half-saved behind the Save button.
fn approvals_section(p: &Pal, f: &BotPanel, bot: &Bot) -> El {
    let asking = bot.approval.as_deref() == Some("ask");
    let words = col()
        .key("approval-words")
        .grow(1.0)
        .min_w(0.0)
        .gap(2.0)
        .child(text("Önce sor").font(TextStyle::new(14.0, 500.0)).color(p.text))
        .child(
            text("Bot bir adım atmadan önce sohbette bir onay kartı gösterir ve siz izin verene kadar bekler. Değişiklik hemen uygulanır.")
                .font(type_::LABEL)
                .color(p.muted)
                .wrap(),
        );
    let mut out = col().key("approvals").w_full().gap(6.0).child(section_title(p, "t-approvals", "Onaylar")).child(
        row()
            .key("approval-row")
            .role("switch")
            .label("Önce sor")
            .w_full()
            .px(16.0)
            .py(12.0)
            .gap(16.0)
            .radius(16.0)
            .center_y()
            .fill(shell::soft(p))
            .child(words)
            .child(shell::switch(p, "approval-switch", asking))
            .on_press(move |s: &mut Host| s.set_approval(!asking)),
    );
    if asking {
        out = out
            .child(rule_list(
                p,
                "allow",
                "Sormadan izin ver",
                "Araç adı ya da Bash(komut) olarak yazılır: Bash(git status) yalnızca o komuttur, Bash(git status *) onunla başlayan her komuttur. Örn. Edit, Bash(ls *). Birden çok komut içeren satırlara bu kurallar uymaz.",
                &bot.allow_rules,
                &f.allow_rule,
                |s| &mut s.bot_panel.allow_rule,
                Rules::Allow,
            ))
            .child(rule_list(
                p,
                "ask",
                "Her zaman sor",
                "Daha geniş bir izin kuralı olsa bile bu kurallara uyan adım için kart gösterilir. Bash yazarsanız her komut sorulur.",
                &bot.ask_rules,
                &f.ask_rule,
                |s| &mut s.bot_panel.ask_rule,
                Rules::Ask,
            ));
    }
    out
}

#[allow(clippy::too_many_arguments)]
fn rule_list(p: &Pal, key: &str, title: &str, hint: &str, rules: &[String], edit: &TextEdit, get: fn(&mut Host) -> &mut TextEdit, which: Rules) -> El {
    let mut list = col().key(format!("rules-{key}")).w_full().gap(0.0).radius(16.0).fill(shell::soft(p));
    for (i, rule) in rules.iter().enumerate() {
        let gone = rule.clone();
        list = list.child(
            row()
                .key(format!("rule-{key}-{i}"))
                .w_full()
                .min_h(44.0)
                .px(16.0)
                .py(6.0)
                .gap(12.0)
                .center_y()
                .child(text(rule.clone()).color(p.text).truncate().grow(1.0).min_w(0.0))
                .child(
                    button(p, &format!("rule-{key}-drop-{i}"), "Kaldır", Variant::Neutral, None, true)
                        .on_press(move |s: &mut Host| s.change_rules(which, gone.clone(), false)),
                ),
        );
    }
    if rules.is_empty() {
        list = list.child(
            row().key(format!("rules-{key}-empty")).w_full().px(16.0).py(12.0).child(text("Kural yok").font(type_::LABEL).color(p.muted)),
        );
    }
    let adding = row()
        .key(format!("rule-{key}-add"))
        .w_full()
        .gap(8.0)
        .items_start()
        .child(input(p, &format!("rule-{key}"), title, "Araç adı ya da Bash(komut)", edit, false, get).w(0.0).grow(1.0).min_w(0.0))
        .child(button(p, &format!("rule-{key}-add-button"), "Ekle", Variant::Neutral, None, true).on_press(move |s: &mut Host| {
            let edit = match which {
                Rules::Allow => &mut s.bot_panel.allow_rule,
                Rules::Ask => &mut s.bot_panel.ask_rule,
            };
            let written = edit.text.clone();
            *edit = TextEdit::new("");
            s.change_rules(which, written, true);
        }));
    labelled(p, &format!("rules-{key}-box"), title, Some(hint)).child(list).child(adding)
}

impl Host {
    /// Switches the bot between full access and asking first, at once.
    pub(crate) fn set_approval(&mut self, ask: bool) {
        let (api, id) = (self.api.clone(), self.bot_panel.bot.clone());
        let change = protocol::UpdateBot { approval: Some(if ask { "ask" } else { "full" }.into()), ..Default::default() };
        self.act(async move { Ok(Loaded::Bot(api.update_bot(&id, &change).await?)) });
    }

    /// Adds `rule` to a list or takes it off, at once; the server says which rules it cannot take.
    pub(crate) fn change_rules(&mut self, which: Rules, rule: String, add: bool) {
        let Some(bot) = self.store.bots().iter().find(|b| b.id == self.bot_panel.bot) else { return };
        let Some(list) = rules_after(bot, which, &rule, add) else { return };
        let (api, id) = (self.api.clone(), bot.id.clone());
        let change = match which {
            Rules::Allow => protocol::UpdateBot { allow_rules: Some(list), ..Default::default() },
            Rules::Ask => protocol::UpdateBot { ask_rules: Some(list), ..Default::default() },
        };
        self.act(async move { Ok(Loaded::Bot(api.update_bot(&id, &change).await?)) });
    }
}

impl Host {
    /// Read quietly: the answer is the same for every bot, and a server that does not know it has nothing to say.
    pub(crate) fn load_browser_status(&self, bot: String) {
        let api = self.api.clone();
        self.job(async move {
            Ok(match api.browser_status().await {
                Ok(status) => Loaded::BrowserStatus(bot, status),
                Err(_) => Loaded::Done,
            })
        });
    }
}

/// The bot's own computer: the owner's switch, the image it is made from, whether this server can run one, and a
/// reset that removes it together with its files.
fn computer_section(p: &Pal, f: &BotPanel) -> El {
    let default_image = f.computer_status.as_ref().map(|st| st.default_image.clone()).unwrap_or_else(|| "debian:stable-slim".into());
    let (line, color) = match &f.computer_status {
        None => (String::new(), p.muted),
        Some(st) if st.available => (format!("Kullanılacak program: {}", st.binary.as_deref().unwrap_or("")), p.muted),
        Some(st) => (format!("Bilgisayar kullanılamıyor: {}", st.reason.as_deref().unwrap_or("")), p.danger),
    };
    let mut words = col()
        .key("computer-words")
        .grow(1.0)
        .min_w(0.0)
        .gap(2.0)
        .child(text("Bot kendi bilgisayarını kullansın").font(TextStyle::new(14.0, 500.0)).color(p.text))
        .child(
            text("Bot, Docker içinde ona ayrılmış bir Linux kapsayıcısında komut çalıştırır; ana bilgisayarınızın dosyalarına dokunamaz. Dosyaları bu bota özel kalır, 30 dakika kullanılmazsa durdurulur.")
                .font(type_::LABEL)
                .color(p.muted)
                .wrap(),
        );
    if !line.is_empty() {
        words = words.child(text(line).key("computer-status").font(type_::LABEL).color(color).wrap());
    }
    let mut out = col().key("computer").w_full().gap(6.0).child(section_title(p, "t-computer", "Bilgisayar")).child(
        row()
            .key("computer-row")
            .role("switch")
            .label("Bilgisayar")
            .w_full()
            .px(16.0)
            .py(12.0)
            .gap(16.0)
            .radius(16.0)
            .center_y()
            .fill(shell::soft(p))
            .child(words)
            .child(shell::switch(p, "computer-switch", f.computer))
            .on_press(|s: &mut Host| s.bot_panel.computer = !s.bot_panel.computer),
    );
    if f.computer {
        out = out
            .child(labelled(p, "computer-image", "İmaj", Some("Boş bırakırsanız sunucunun varsayılanı kullanılır; değişirse kapsayıcı yeni imajdan yeniden yapılır, dosyalar kalır.")).child(input(
                p,
                "computer-image",
                "İmaj",
                &default_image,
                &f.computer_image,
                false,
                |s| &mut s.bot_panel.computer_image,
            )))
            .child(
                row().key("computer-reset-row").w_full().child(
                    button(p, "computer-reset", "Bilgisayarı sıfırla", Variant::Neutral, None, !f.busy).on_press(|s: &mut Host| s.ask_reset_computer()),
                ),
            );
    }
    out
}

impl Host {
    /// Read quietly: the answer is the same for every bot, and a server that does not know it has nothing to say.
    pub(crate) fn load_computer_status(&self, bot: String) {
        let api = self.api.clone();
        self.job(async move {
            Ok(match api.computer_status().await {
                Ok(status) => Loaded::ComputerStatus(bot, status),
                Err(_) => Loaded::Done,
            })
        });
    }

    /// Removing the computer takes its files with it, so the owner is asked first.
    pub(crate) fn ask_reset_computer(&mut self) {
        self.asking = Some(Ask::Yes {
            title: "Bilgisayarı sıfırla".into(),
            words: "Botun bilgisayarı ve içindeki bütün dosyalar silinecek. Bir sonraki kullanımda boş bir bilgisayar yapılır. Geri alınamaz.".into(),
            yes: "Sıfırla",
            then: YesFor::ResetComputer(self.bot_panel.bot.clone()),
        });
    }
}

/// The bot's routines, each on or off, run now or deleted, then one to add, daily at a time.
fn routines(s: &Host, p: &Pal) -> Vec<El> {
    let f = &s.bot_panel;
    let list: Vec<&protocol::Routine> = s.store.routines().iter().filter(|r| r.bot == f.bot).collect();
    let mut card = col().key("routines").w_full().px(16.0).py(8.0).radius(16.0).fill(shell::soft(p));
    if list.is_empty() {
        card = card.child(panels::line("routines-none".into()).child(panels::faint(p, "Rutin yok.")));
    }
    for r in list {
        let (a, b, open, bot) = (r.id.clone(), r.id.clone(), r.id.clone(), r.bot.clone());
        let when = format!("{} · {}", panels::schedule_words(&r.schedule), r.timezone);
        card = card.child(
            panels::line(format!("routine-{}", r.id))
                .child(
                    col()
                        .key("routine-text")
                        .role("button")
                        .label(format!("{} rutinini aç", r.name))
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(2.0)
                        .child(text(r.name.clone()).color(p.text))
                        .child(text(when).font(type_::LABEL).color(p.faint))
                        .on_press(move |s: &mut Host| s.open_routine(Some(&open), &bot)),
                )
                .child(
                    button(p, &format!("routine-run-{}", r.id), "Şimdi çalıştır", Variant::Neutral, None, true)
                        .on_press(move |s: &mut Host| s.routine(b.clone(), "run")),
                )
                .child(
                    shell::switch(p, &format!("routine-on-{}", r.id), r.enabled)
                        .on_press(move |s: &mut Host| s.routine(a.clone(), "toggle")),
                ),
        );
    }
    let bot = f.bot.clone();
    vec![
        card,
        row().key("routine-new").w_full().child(spacer()).child(
            button(p, "routine-add", "Yeni rutin", Variant::Neutral, None, true)
                .on_press(move |s: &mut Host| s.open_routine(None, &bot)),
        ),
    ]
}

#[cfg(test)]
mod tests {
    use super::{BotPanel, avatar_value, check, create_for, update_for};
    use protocol::{Bot, UpdateBot};
    use rune::TextEdit;

    fn bot() -> Bot {
        Bot {
            id: "b1".into(),
            name: "Kâtip".into(),
            group: Some("g1".into()),
            avatar: Some("object:star".into()),
            instructions: Some("Kısa yaz.".into()),
            ..Default::default()
        }
    }

    fn page_of(bot: &Bot) -> BotPanel {
        BotPanel {
            bot: bot.id.clone(),
            name: TextEdit::new(&bot.name),
            face: Some("star".into()),
            group: bot.group.clone(),
            instructions: TextEdit::new(bot.instructions.as_deref().unwrap_or("")),
            color: bot.color.clone(),
            description: TextEdit::new(bot.description.as_deref().unwrap_or("")),
            ..Default::default()
        }
    }

    #[test]
    fn a_colour_picked_and_a_description_cleared_are_sent() {
        let b = Bot { color: Some("#2B8152".into()), description: Some("Yazar".into()), ..bot() };
        let mut f = page_of(&b);
        (f.color, f.description) = (Some("#e91e7a".into()), TextEdit::new(" "));
        let want = UpdateBot { color: Some("#e91e7a".into()), description: Some(String::new()), ..Default::default() };
        assert_eq!(update_for(&f, &b, true), want);
    }

    #[test]
    fn a_rule_is_added_once_and_removed_by_its_text() {
        use super::{Rules, rules_after};
        let bot = Bot { allow_rules: vec!["Edit".into()], ask_rules: vec!["Bash".into()], ..bot() };
        assert_eq!(rules_after(&bot, Rules::Allow, " Bash(git status) ", true), Some(vec!["Edit".into(), "Bash(git status)".into()]));
        assert_eq!(rules_after(&bot, Rules::Allow, "Edit", true), None, "it is there already");
        assert_eq!(rules_after(&bot, Rules::Allow, "  ", true), None);
        assert_eq!(rules_after(&bot, Rules::Allow, "Edit", false), Some(vec![]));
        assert_eq!(rules_after(&bot, Rules::Allow, "Write", false), None, "nothing to remove");
        assert_eq!(rules_after(&bot, Rules::Ask, "Edit", true), Some(vec!["Bash".into(), "Edit".into()]), "the lists are apart");
    }

    #[test]
    fn a_page_left_as_it_was_sends_nothing() {
        let b = bot();
        assert_eq!(update_for(&page_of(&b), &b, true), UpdateBot::default());
    }

    #[test]
    fn taking_a_bot_out_of_its_group_sends_an_empty_group_and_a_manager_flip_sends_only_that() {
        let b = bot();
        let mut f = page_of(&b);
        f.group = None;
        assert_eq!(update_for(&f, &b, true), UpdateBot { group: Some(String::new()), ..Default::default() });
        let mut f = page_of(&b);
        f.manager = true;
        assert_eq!(update_for(&f, &b, true), UpdateBot { manager: Some(true), ..Default::default() });
    }

    #[test]
    fn someone_editing_a_shared_bot_sends_neither_its_place_nor_the_manager_mark() {
        let b = bot();
        let mut f = page_of(&b);
        (f.group, f.manager) = (None, true);
        f.name = TextEdit::new("Yazman");
        assert_eq!(update_for(&f, &b, false), UpdateBot { name: Some("Yazman".into()), ..Default::default() });
    }

    #[test]
    fn an_emoji_written_over_the_face_is_sent_and_a_new_bot_carries_what_was_written() {
        let b = bot();
        let mut f = page_of(&b);
        f.emoji = TextEdit::new("🦊");
        assert_eq!(update_for(&f, &b, true), UpdateBot { avatar: Some("🦊".into()), ..Default::default() });
        let mut f = BotPanel { face: Some("leaf".into()), engine: Some("codezal".into()), ..Default::default() };
        f.name = TextEdit::new(" Bahçe ");
        let new = create_for(&f);
        assert_eq!(
            (new.name.as_str(), new.avatar.as_deref(), new.engine.as_deref()),
            ("Bahçe", Some("object:leaf"), Some("codezal"))
        );
        assert_eq!((new.group, new.instructions, new.model), (None, None, None));
    }

    #[test]
    fn a_page_without_a_name_or_with_a_long_emoji_is_not_sent() {
        assert!(check(&BotPanel::default()).is_err());
        let mut f = BotPanel { name: TextEdit::new("Ada"), ..Default::default() };
        assert!(check(&f).is_ok());
        f.emoji = TextEdit::new(&"x".repeat(17));
        assert!(check(&f).is_err());
    }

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

fn follow_up_time(ms: i64) -> String {
    let t = rune::LocalTime::at(ms);
    format!("{:02}.{:02}.{} {:02}:{:02}", t.day, t.month, t.year, t.hour, t.minute)
}

/// What the bot keeps for itself to come back to: each wakes it once, in the chat it was set in, at its time. The
/// person can drop one. They are not routines and are not among them.
fn follow_ups(p: &Pal, list: &[protocol::FollowUp]) -> El {
    let mut c = col()
        .key("follow-ups")
        .w_full()
        .gap(8.0)
        .child(section_title(p, "t-follow-ups", "Takipler"))
        .child(
            text("Her biri botun kendisi için tuttuğu bir takiptir, rutin değildir; rutinler arasında görünmez. Zamanı gelince bot kendi notuyla bir kez uyanır. Botuna neleri takip ettiğini sorabilir ya da birini bırakmasını söyleyebilirsin.")
                .font(type_::LABEL)
                .color(p.muted)
                .wrap(),
        );
    if list.is_empty() {
        return c.child(panels::faint(p, "Açık takip yok."));
    }
    for f in list {
        let id = f.id.clone();
        c = c.child(
            row()
                .key(format!("follow-up-{}", f.id))
                .w_full()
                .gap(10.0)
                .px(12.0)
                .py(10.0)
                .radius(12.0)
                .border(1.0, p.border_muted)
                .center_y()
                .child(
                    col()
                        .key(format!("follow-up-words-{}", f.id))
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(2.0)
                        .child(text(f.note.clone()).color(p.text).wrap())
                        .child(text(follow_up_time(f.due_at)).font(type_::LABEL).color(p.muted)),
                )
                .child(
                    button(p, &format!("follow-up-drop-{}", f.id), "Bırak", Variant::Neutral, None, true)
                        .on_press(move |s: &mut Host| s.drop_follow_up(id.clone())),
                ),
        );
    }
    c
}

impl Host {
    /// Read quietly: a bot that is someone else's has none to show.
    pub(crate) fn load_follow_ups(&self, bot: String) {
        let api = self.api.clone();
        self.job(async move {
            Ok(match api.followups(&bot).await {
                Ok(l) => Loaded::FollowUps(bot, l.follow_ups),
                Err(_) => Loaded::FollowUps(bot, vec![]),
            })
        });
    }

    pub(crate) fn drop_follow_up(&mut self, id: String) {
        let (api, bot) = (self.api.clone(), self.bot_panel.bot.clone());
        self.act(async move {
            api.drop_followup(&id).await?;
            Ok(Loaded::FollowUps(bot.clone(), api.followups(&bot).await?.follow_ups))
        });
    }
}

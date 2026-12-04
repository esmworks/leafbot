//! The screens beside the chat: a bot's panel (its settings, who it is shared with, its notes and routines) and the
//! parts of the app's settings that read from the server (Pi's model providers, the person's own notes, pairing a
//! phone, people and signed-in devices; `settings` lays them out).
//! Each change goes to the server at once; lists come back through the live feed (bots, routines) or are read
//! again after the change (notes, providers, devices).

use super::{Host, Incoming};
use protocol::{BotShare, ShareLevel};
use rune::tok::type_;
use rune::{Color, El, TextEdit, col, el, row, spacer, text, text_input};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

/// What the main area shows.
#[derive(Clone, PartialEq, Default)]
pub enum Screen {
    #[default]
    Chat,
    Bot(String),
    /// The page that makes a bot: the bot's page with nothing written yet.
    NewBot,
    Settings,
}

/// A bot's page: the fields as they are being written, and its notes as last read. A new bot has no id yet.
#[derive(Default)]
pub struct BotPanel {
    pub bot: String,
    pub name: TextEdit,
    /// The object face picked, when the face is one.
    pub face: Option<String>,
    /// An emoji written instead of a face; it wins over the face while it is there.
    pub emoji: TextEdit,
    /// The colour picked, `#rrggbb`; none keeps the one taken from the bot's id.
    pub color: Option<String>,
    pub description: TextEdit,
    /// The group the bot goes in; none keeps it ungrouped.
    pub group: Option<String>,
    /// A new group to make and put the bot in, over the one picked.
    pub new_group: TextEdit,
    pub model: TextEdit,
    pub instructions: TextEdit,
    /// What runs it; none takes the server's default. Chosen only when the bot is made.
    pub engine: Option<String>,
    pub manager: bool,
    /// The advanced settings are unfolded.
    pub advanced: bool,
    /// A save or a making is on its way, so a second press does not send it again.
    pub busy: bool,
    pub shares: Vec<BotShare>,
    pub notes: Option<protocol::Notes>,
    pub note: TextEdit,
    pub routine_name: TextEdit,
    pub routine_prompt: TextEdit,
    pub routine_time: TextEdit,
}

/// A section of the settings.
#[derive(Clone, Copy, PartialEq, Default)]
pub enum Tab {
    Profile,
    #[default]
    General,
    Providers,
    Memory,
    Routines,
    Groups,
    People,
    Connection,
    About,
}

/// The settings screen.
#[derive(Default)]
pub struct Settings {
    pub tab: Tab,
    /// What is typed in the search over the sections.
    pub find: TextEdit,
    /// The name of a group being added.
    pub group_name: TextEdit,
    pub providers: Option<Vec<protocol::Provider>>,
    /// The provider whose key is being written.
    pub provider: Option<String>,
    pub key: TextEdit,
    pub base_url: TextEdit,
    pub notes: Option<protocol::Notes>,
    pub note: TextEdit,
    /// The pairing link, the QR code's side in modules and its dark modules, row by row.
    pub pair: Option<(String, usize, Vec<bool>)>,
    pub sessions: Option<Vec<protocol::ServerSession>>,
}

/// What a panel's request brought back.
pub enum Loaded {
    Notes(Option<String>, protocol::Notes),
    Providers(Vec<protocol::Provider>),
    Sessions(Vec<protocol::ServerSession>),
    Pair(protocol::account::PairCode),
    /// A line to show at the top of the panel: what was done, or why it was not.
    Said(String),
    /// A bot as its page saved it.
    Saved(protocol::Bot),
    /// Why a bot's page was not saved, and a folder the save made before it failed.
    Refused(String, Option<String>),
    /// A bot as it was archived.
    Archived(protocol::Bot),
    /// A bot as a menu of the list changed it.
    Bot(protocol::Bot),
    /// A bot archived from the list's menu, which a note can bring back.
    ArchivedFromList(protocol::Bot),
    /// Folders as they were renamed or moved.
    Groups(Vec<protocol::Group>),
    /// A new folder, and the bot moved into it.
    Folder(protocol::Group, Option<protocol::Bot>),
    GroupGone(String),
    /// Why a change made from the list did not happen: the note at the bottom says it, as the list has no line.
    Failed(String),
}

fn edit(text: &str) -> TextEdit {
    TextEdit::new(text)
}

/// The time zone a new routine runs in: the computer's own.
pub(crate) fn local_zone() -> String {
    if let Ok(tz) = std::env::var("TZ")
        && !tz.is_empty()
    {
        return tz.trim_start_matches(':').to_owned();
    }
    std::fs::read_link("/etc/localtime")
        .ok()
        .and_then(|p| p.to_str().and_then(|s| s.split("zoneinfo/").nth(1)).map(str::to_owned))
        .unwrap_or_else(|| "UTC".into())
}

impl Host {
    /// Runs a panel's request; a failure becomes the panel's line.
    pub(crate) fn job(&self, work: impl std::future::Future<Output = anyhow::Result<Loaded>> + Send + 'static) {
        self.spawn(async move {
            Some(Incoming::Panel(match work.await {
                Ok(loaded) => loaded,
                Err(e) => Loaded::Said(format!("Olmadı: {e:#}")),
            }))
        });
    }

    pub(crate) fn apply_loaded(&mut self, loaded: Loaded) {
        match loaded {
            Loaded::Notes(None, notes) => self.settings.notes = Some(notes),
            Loaded::Notes(Some(bot), notes) => {
                if self.open_bot_id() == Some(bot.as_str()) {
                    self.panel_notes = Some((bot.clone(), notes.clone()));
                }
                if bot == self.bot_panel.bot {
                    self.bot_panel.notes = Some(notes);
                }
            }
            Loaded::Providers(list) => self.settings.providers = Some(list),
            Loaded::Sessions(list) => self.settings.sessions = Some(list),
            Loaded::Pair(code) => {
                let link = code.to_link();
                match qrcode::QrCode::new(link.as_bytes()) {
                    Ok(qr) => {
                        let dark = qr.to_colors().into_iter().map(|c| c == qrcode::Color::Dark).collect();
                        self.settings.pair = Some((link, qr.width(), dark));
                    }
                    Err(e) => self.said = Some(format!("QR kodu çizilemedi: {e}")),
                }
            }
            Loaded::Said(line) => self.said = Some(line),
            Loaded::Refused(why, folder) => self.refused(why, folder),
            Loaded::Saved(bot) => self.saved(bot),
            Loaded::Archived(bot) => self.archived(bot),
            Loaded::Bot(bot) => self.store.apply(protocol::ServerMsg::Bot { rev: 0, bot }),
            Loaded::ArchivedFromList(bot) => self.archived_from_list(bot),
            Loaded::Groups(groups) => {
                for group in groups {
                    self.store.apply(protocol::ServerMsg::Group { rev: 0, group });
                }
            }
            Loaded::Folder(group, bot) => {
                self.store.apply(protocol::ServerMsg::Group { rev: 0, group });
                if let Some(bot) = bot {
                    self.store.apply(protocol::ServerMsg::Bot { rev: 0, bot });
                }
            }
            Loaded::GroupGone(id) => self.store.apply(protocol::ServerMsg::GroupDeleted { rev: 0, id }),
            Loaded::Failed(why) => self.say(why, None),
        }
    }

    pub(crate) fn open_bot(&mut self, id: &str) {
        self.mark_seen();
        let Some(bot) = self.store.bots().iter().find(|b| b.id == id) else { return };
        let avatar = bot.avatar.as_deref().unwrap_or("").trim();
        let face = avatar.strip_prefix("object:").map(str::to_owned);
        self.bot_panel = BotPanel {
            bot: bot.id.clone(),
            name: edit(&bot.name),
            emoji: edit(if face.is_some() { "" } else { avatar }),
            color: bot.color.clone(),
            description: edit(bot.description.as_deref().unwrap_or("")),
            face,
            group: bot.group.clone().filter(|g| self.store.groups().iter().any(|x| x.id == *g)),
            engine: bot.engine.clone(),
            manager: bot.manager == Some(true),
            model: edit(bot.model.as_deref().unwrap_or("")),
            instructions: edit(bot.instructions.as_deref().unwrap_or("")),
            shares: bot.shares.clone(),
            routine_time: edit("09:00"),
            ..Default::default()
        };
        self.screen = Screen::Bot(id.to_owned());
        self.account_menu = false;
        self.chats_menu = false;
        self.said = None;
        self.load_notes(Some(id.to_owned()));
    }

    pub(crate) fn open_settings(&mut self) {
        self.mark_seen();
        self.screen = Screen::Settings;
        self.account_menu = false;
        // A search left from the last visit would hide sections the person did not filter out this time.
        self.settings.find = TextEdit::new("");
        self.said = None;
        self.settings.provider = None;
        self.load_notes(None);
        let api = self.api.clone();
        self.job(async move { Ok(Loaded::Providers(api.providers().await?)) });
        self.load_sessions();
    }

    pub(crate) fn load_notes(&self, bot: Option<String>) {
        let api = self.api.clone();
        self.job(async move { Ok(Loaded::Notes(bot.clone(), api.notes(bot.as_deref()).await?)) });
    }

    fn load_sessions(&self) {
        let api = self.api.clone();
        self.job(async move { Ok(Loaded::Sessions(api.sessions().await?.sessions)) });
    }

    pub(crate) fn share_level(&self, person: Option<&str>) -> Option<ShareLevel> {
        self.bot_panel.shares.iter().find(|s| s.person.as_deref() == person).map(|s| s.level)
    }

    pub(crate) fn set_share(&mut self, person: Option<String>, level: Option<ShareLevel>) {
        let shares = &mut self.bot_panel.shares;
        shares.retain(|s| s.person != person);
        if let Some(level) = level {
            shares.push(BotShare { person, level });
        }
        let body = protocol::BotShares { shares: shares.clone() };
        let (api, bot) = (self.api.clone(), self.bot_panel.bot.clone());
        self.job(async move {
            api.set_bot_shares(&bot, &body).await?;
            Ok(Loaded::Said("Paylaşım kaydedildi.".into()))
        });
    }

    fn add_note(&mut self, bot: Option<String>) {
        let field = if bot.is_some() { &mut self.bot_panel.note } else { &mut self.settings.note };
        let text = field.text.trim().to_owned();
        if text.is_empty() {
            return;
        }
        *field = TextEdit::new("");
        let api = self.api.clone();
        self.job(async move {
            api.new_note(bot.as_deref(), &protocol::NewNote { text, essential: false }).await?;
            Ok(Loaded::Notes(bot.clone(), api.notes(bot.as_deref()).await?))
        });
    }

    fn note_essential(&self, bot: Option<String>, id: String, essential: bool) {
        let api = self.api.clone();
        self.job(async move {
            api.edit_note(&id, &protocol::EditNote { essential: Some(essential), ..Default::default() }).await?;
            Ok(Loaded::Notes(bot.clone(), api.notes(bot.as_deref()).await?))
        });
    }

    fn forget_note(&self, bot: Option<String>, id: String) {
        let api = self.api.clone();
        self.job(async move {
            api.forget_note(&id).await?;
            Ok(Loaded::Notes(bot.clone(), api.notes(bot.as_deref()).await?))
        });
    }

    pub(crate) fn add_routine(&mut self) {
        let f = &mut self.bot_panel;
        let (name, prompt, time) = (f.routine_name.text.trim().to_owned(), f.routine_prompt.text.trim().to_owned(), f.routine_time.text.trim().to_owned());
        if name.is_empty() || prompt.is_empty() {
            self.said = Some("Rutinin adı ve ne yapacağı gerekli.".into());
            return;
        }
        let routine = protocol::NewRoutine { name, prompt, schedule: protocol::Schedule::Daily { time }, timezone: local_zone(), enabled: Some(true) };
        f.routine_name = TextEdit::new("");
        f.routine_prompt = TextEdit::new("");
        let (api, bot) = (self.api.clone(), f.bot.clone());
        self.job(async move {
            api.new_routine(&bot, &routine).await?;
            Ok(Loaded::Said("Rutin eklendi.".into()))
        });
    }

    pub(crate) fn routine(&self, id: String, what: &'static str) {
        let api = self.api.clone();
        let enabled = self.store.routines().iter().find(|r| r.id == id).is_some_and(|r| r.enabled);
        self.job(async move {
            let said = match what {
                "run" => api.run_routine(&id).await.map(|_| "Rutin başladı; sohbetinde görünür."),
                "delete" => api.delete_routine(&id).await.map(|_| "Rutin silindi."),
                _ => {
                    let change = protocol::EditRoutine { enabled: Some(!enabled), ..Default::default() };
                    api.edit_routine(&id, &change).await.map(|_| if enabled { "Rutin kapatıldı." } else { "Rutin açıldı." })
                }
            }?;
            Ok(Loaded::Said(said.into()))
        });
    }

    pub(crate) fn save_provider(&mut self) {
        let Some(id) = self.settings.provider.take() else { return };
        let key = Some(self.settings.key.text.trim().to_owned()).filter(|k| !k.is_empty());
        let base_url = Some(self.settings.base_url.text.trim().to_owned()).filter(|u| !u.is_empty());
        self.settings.key = TextEdit::new("").secure();
        let api = self.api.clone();
        self.job(async move {
            api.set_provider(&id, &protocol::SetProvider { key, base_url }).await?;
            Ok(Loaded::Providers(api.providers().await?))
        });
    }

    pub(crate) fn delete_provider(&self, id: String) {
        let api = self.api.clone();
        self.job(async move {
            api.delete_provider(&id).await?;
            Ok(Loaded::Providers(api.providers().await?))
        });
    }

    pub(crate) fn pair(&self) {
        let api = self.api.clone();
        self.job(async move {
            match api.pair_code().await {
                Ok(code) => Ok(Loaded::Pair(code)),
                // A server only on this computer has no address a phone can reach.
                Err(e) => Ok(Loaded::Said(format!(
                    "Telefon bu sunucuya ulaşamıyor: sunucu bir genel adresle (--public-url) çalışmalı. Sunucunun cevabı: {e:#}"
                ))),
            }
        });
    }

    pub(crate) fn end_session(&self, id: String) {
        let api = self.api.clone();
        self.job(async move {
            api.end_session(&id).await?;
            Ok(Loaded::Sessions(api.sessions().await?.sessions))
        });
    }
}

pub(crate) fn title(p: &Pal, key: &str, words: &str) -> El {
    el().key(key.to_owned()).pt(22.0).pb(4.0).child(text(words.to_owned()).font(type_::TITLE).color(p.text))
}

pub(crate) fn faint(p: &Pal, words: impl Into<String>) -> El {
    text(words.into()).color(p.faint).wrap()
}

/// A labelled field; `lines` lets it grow to several lines.
pub(crate) fn field(p: &Pal, key: &str, label: &str, value: &TextEdit, lines: bool, get: fn(&mut Host) -> &mut TextEdit) -> El {
    let mut input = text_input(value, type_::BODY).key(format!("{key}-input")).label(label.to_owned()).color(p.text).placeholder(label, p.faint).on_edit(get);
    if !lines {
        input = input.single_line();
    }
    col()
        .key(key.to_owned())
        .w_full()
        .gap(4.0)
        .child(text(label.to_owned()).font(type_::LABEL).color(p.muted))
        .child(el().key(format!("{key}-box")).w_full().px(10.0).py(8.0).radius(6.0).fill(p.layer2).border(1.0, p.border_muted).child(input.grow(1.0)))
}

/// A choice that shows whether it is the one made.
pub(crate) fn choice(p: &Pal, key: &str, label: &str, on: bool) -> El {
    el().key(key.to_owned())
        .role("button")
        .label(label.to_owned())
        .px(10.0)
        .py(5.0)
        .radius(6.0)
        .fill(if on { p.row_active } else { Color::TRANSPARENT })
        .border(1.0, if on { p.border } else { p.border_muted })
        .hover(p.hover)
        .child(text(label.to_owned()).font(type_::LABEL).color(if on { p.text } else { p.muted }))
}

pub(crate) fn line(key: String) -> El {
    row().key(key).w_full().gap(8.0).py(4.0).center_y()
}

/// The notes a bot keeps, or with no bot those about the person; each can be kept always in mind or forgotten.
pub(crate) fn notes(s: &Host, p: &Pal, bot: Option<&str>) -> Vec<El> {
    let (loaded, field_value, get): (&Option<protocol::Notes>, &TextEdit, fn(&mut Host) -> &mut TextEdit) = match bot {
        Some(_) => (&s.bot_panel.notes, &s.bot_panel.note, |s| &mut s.bot_panel.note),
        None => (&s.settings.notes, &s.settings.note, |s| &mut s.settings.note),
    };
    let mut out = Vec::new();
    let Some(n) = loaded else {
        out.push(faint(p, "Okunuyor…"));
        return out;
    };
    out.push(faint(p, format!("Hep bağlamda olanlar: {} / {} bayt. Diğerlerini bot ararken bulur.", n.essential_bytes, n.essential_budget)));
    if n.notes.is_empty() {
        out.push(faint(p, "Not yok."));
    }
    for note in &n.notes {
        let (id, id2, b1, b2) = (note.id.clone(), note.id.clone(), bot.map(str::to_owned), bot.map(str::to_owned));
        let essential = note.essential;
        let by = if note.origin == "bot" { "bot yazdı" } else { "siz yazdınız" };
        out.push(
            line(format!("note-{}", note.id))
                .child(col().key("note-text").grow(1.0).gap(2.0).child(text(note.text.clone()).color(p.text)).child(text(by).font(type_::LABEL).color(p.faint)))
                .child(choice(p, &format!("ess-{}", note.id), "Hep bağlamda", essential).on_press(move |s: &mut Host| s.note_essential(b1.clone(), id.clone(), !essential)))
                .child(button(p, &format!("forget-{}", note.id), "Unut", Variant::GhostMuted, None, true).on_press(move |s: &mut Host| s.forget_note(b2.clone(), id2.clone()))),
        );
    }
    let b = bot.map(str::to_owned);
    out.push(
        row()
            .key("note-new")
            .w_full()
            .gap(8.0)
            .items_end()
            .child(el().key("note-new-field").grow(1.0).child(field(p, "note-field", "Yeni not", field_value, true, get)))
            .child(button(p, "note-add", "Ekle", Variant::Neutral, None, true).on_press(move |s: &mut Host| s.add_note(b.clone()))),
    );
    out
}

pub(crate) fn schedule_words(schedule: &protocol::Schedule) -> String {
    use protocol::Schedule::*;
    match schedule {
        Hourly { minute } => format!("her saat :{minute:02}"),
        Daily { time } => format!("her gün {time}"),
        Weekdays { time } => format!("hafta içi {time}"),
        Weekly { days, time } => format!("haftada {} gün, {time}", days.len()),
        Monthly { day, time } => format!("her ayın {day}. günü {time}"),
        Interval { minutes } => format!("{minutes} dakikada bir"),
        Cron { expr } => format!("cron {expr}"),
        _ => "bilinmeyen zamanlama".into(),
    }
}

/// A QR code, a row at a time, each run of one colour one box.
fn qr(width: usize, dark: &[bool]) -> El {
    let m = 5.0;
    let mut grid = col().key("qr").padding(4.0 * m).fill(Color::WHITE);
    for y in 0..width {
        let mut r = row().key(format!("qr-{y}")).h(m);
        let mut x = 0;
        while x < width {
            let (d, start) = (dark[y * width + x], x);
            while x < width && dark[y * width + x] == d {
                x += 1;
            }
            r = r.child(el().w((x - start) as f32 * m).h(m).fill(if d { Color::BLACK } else { Color::WHITE }));
        }
        grid = grid.child(r);
    }
    grid
}

/// Pi's model providers, each with its key set or not; one at a time is being written.
pub(crate) fn providers(s: &Host, p: &Pal) -> Vec<El> {
    let f = &s.settings;
    let mut sections = vec![faint(p, "Pi ile çalışan botlar modeli buradan seçilen sağlayıcının anahtarıyla kullanır. Anahtar sunucuda mühürlü saklanır.")];
    match &f.providers {
        None => sections.push(faint(p, "Okunuyor…")),
        Some(list) => {
            for pr in list {
                let (a, b) = (pr.id.clone(), pr.id.clone());
                let state = match (pr.set, &pr.base_url) {
                    (true, Some(url)) => format!("ayarlı · {url}"),
                    (true, None) => "anahtar var".into(),
                    _ => "ayarlı değil".into(),
                };
                let mut r = line(format!("provider-{}", pr.id))
                    .child(col().key("provider-text").grow(1.0).gap(2.0).child(text(pr.name.clone()).color(p.text)).child(text(state).font(type_::LABEL).color(p.faint)))
                    .child(button(p, &format!("provider-set-{}", pr.id), if pr.set { "Değiştir" } else { "Anahtar gir" }, Variant::Neutral, None, true).on_press(move |s: &mut Host| {
                        s.settings.provider = Some(a.clone());
                        s.settings.key = TextEdit::new("").secure();
                        s.settings.base_url = TextEdit::new("");
                    }));
                if pr.set {
                    r = r.child(button(p, &format!("provider-del-{}", pr.id), "Sil", Variant::GhostMuted, None, true).on_press(move |s: &mut Host| s.delete_provider(b.clone())));
                }
                sections.push(r);
                if f.provider.as_deref() == Some(pr.id.as_str()) {
                    if pr.id == "custom" {
                        sections.push(field(p, "provider-url", "Adres (OpenAI uyumlu, …/v1)", &f.base_url, false, |s| &mut s.settings.base_url));
                    }
                    sections.push(field(p, "provider-key", "API anahtarı", &f.key, false, |s| &mut s.settings.key));
                    sections.push(
                        row()
                            .key("provider-actions")
                            .w_full()
                            .gap(8.0)
                            .child(spacer())
                            .child(button(p, "provider-cancel", "Vazgeç", Variant::Ghost, None, true).on_press(|s: &mut Host| s.settings.provider = None))
                            .child(button(p, "provider-save", "Kaydet", Variant::Submit, None, true).on_press(|s: &mut Host| s.save_provider())),
                    );
                }
            }
        }
    }

    sections
}

/// Everyone on the server, with their role.
pub(crate) fn people(s: &Host, p: &Pal) -> Vec<El> {
    let mut sections = Vec::new();
    for person in &s.people {
        let role = match person.role {
            protocol::account::Role::Owner => "sahip",
            protocol::account::Role::Admin => "yönetici",
            _ => "üye",
        };
        sections.push(line(format!("person-{}", person.id)).child(text(person.name.clone()).color(p.text).grow(1.0)).child(faint(p, role)));
    }
    sections.push(faint(p, "Yeni kişileri openrustbot.com hesabınızdan davet edersiniz; sunucu bağlıyken listeye kendiliğinden gelirler."));

    sections
}

/// Pairing a phone and the devices signed in.
pub(crate) fn connection(s: &Host, p: &Pal) -> Vec<El> {
    let f = &s.settings;
    let mut sections = Vec::new();
    sections.push(title(p, "t-pair", "Telefonu eşle"));
    match &f.pair {
        None => sections.push(
            row().key("pair-row").w_full().child(faint(p, "iPhone uygulamasıyla okutulacak bir QR kodu gösterir; 2 dakika geçerlidir.")).child(spacer()).child(button(p, "pair", "QR kodu göster", Variant::Neutral, None, true).on_press(|s: &mut Host| s.pair())),
        ),
        Some((link, width, dark)) => {
            sections.push(row().key("pair-qr").w_full().child(spacer()).child(qr(*width, dark)).child(spacer()));
            sections.push(faint(p, "Telefonun kamerasıyla ya da uygulamadaki \"QR ile eşle\" ile okutun. Okutulamazsa bu bağlantıyı telefonda açın:"));
            sections.push(text(link.clone()).font(type_::LABEL).color(p.muted).wrap_anywhere());
            sections.push(row().key("pair-again").w_full().child(spacer()).child(button(p, "pair-new", "Yeni kod", Variant::Ghost, None, true).on_press(|s: &mut Host| s.pair())));
        }
    }

    sections.push(title(p, "t-sessions", "Oturum açmış cihazlar"));
    match &f.sessions {
        None => sections.push(faint(p, "Okunuyor…")),
        Some(list) if list.is_empty() => sections.push(faint(p, "Eşlenmiş cihaz yok.")),
        Some(list) => {
            for x in list {
                let id = x.id.clone();
                let mut r = line(format!("session-{}", x.id)).child(text(x.device.clone()).color(p.text).grow(1.0));
                if x.current {
                    r = r.child(faint(p, "bu cihaz"));
                } else {
                    r = r.child(button(p, &format!("session-end-{}", x.id), "Oturumu kapat", Variant::GhostMuted, None, true).on_press(move |s: &mut Host| s.end_session(id.clone())));
                }
                sections.push(r);
            }
        }
    }
    sections
}

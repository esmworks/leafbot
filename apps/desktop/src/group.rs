//! Group chats: their rows in the list, the page that makes one or changes who is in it, and the members panel beside
//! the chat. A group chat has several bots and people; `@Name` in a message picks the bot that answers (the message box
//! offers the bots' names as `@` is typed). Only the chat's owner changes who is in it.

use crate::panels::{self, Loaded, Screen};
use crate::shell::{self, hex};
use crate::{Host, Incoming};
use protocol::{Chat, GroupBot};
use rune::tok::type_;
use rune::{El, TextEdit, TextStyle, Tx, col, el, icon, row, spacer, text};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

/// The page's fields while a group chat is made or its members are changed.
#[derive(Default)]
pub struct Form {
    /// The chat whose members are changed; none while a new one is made.
    pub chat: Option<String>,
    pub title: TextEdit,
    pub bots: Vec<String>,
    pub people: Vec<String>,
    pub busy: bool,
    pub error: Option<String>,
}

fn style(size: f32, weight: f32) -> TextStyle {
    TextStyle::new(size, weight)
}

/// The group chats the person is in, the one with the latest word first.
pub(crate) fn chats(s: &Host) -> Vec<&Chat> {
    let mut out: Vec<&Chat> = s.store.chats().iter().filter(|c| c.group.is_some()).collect();
    let at = |c: &Chat| s.store.messages(&c.id).last().map_or(0, |m| m.created_at);
    out.sort_by_key(|c| std::cmp::Reverse(at(c)));
    out
}

/// Whether the chat on screen is a group chat, and its members.
pub(crate) fn open(s: &Host) -> Option<&Chat> {
    let id = s.chat.as_deref()?;
    s.store.chats().iter().find(|c| c.id == id && c.group.is_some())
}

/// Whether the person is the owner of the group chat.
fn owns(s: &Host, chat: &Chat) -> bool {
    chat.group.as_ref().zip(s.me.as_ref()).is_some_and(|(g, me)| g.owner.id == me.id)
}

/// Names for the `@` menu: the bots of the group chat on screen.
pub(crate) fn bot_names(s: &Host) -> Vec<GroupBot> {
    open(s).and_then(|c| c.group.as_ref()).map(|g| g.bots.clone()).unwrap_or_default()
}

/// A bot's face as the group shows it: its colour under its avatar or first letter.
fn face(bot: &GroupBot, side: f32) -> El {
    let color = shell::bot_color(&protocol::Bot { id: bot.id.clone(), color: bot.color.clone(), ..Default::default() });
    let mark = bot.avatar.clone().filter(|a| !a.is_empty() && !a.contains(':')).unwrap_or_else(|| bot.name.chars().next().map(|c| c.to_uppercase().to_string()).unwrap_or_default());
    el().key(format!("face-{}", bot.id))
        .w(side)
        .h(side)
        .radius(side / 2.0)
        .fill(color)
        .center()
        .child(text(mark).font(style(side * 0.42, 600.0)).color(hex("#ffffff")))
}

fn initials(name: &str) -> String {
    name.split_whitespace().filter_map(|w| w.chars().next()).take(2).collect::<String>().to_uppercase()
}

fn person_face(p: &Pal, name: &str, side: f32) -> El {
    el().key("person-face")
        .w(side)
        .h(side)
        .radius(side / 2.0)
        .fill(p.layer3)
        .center()
        .child(text(initials(name)).font(style(side * 0.38, 600.0)).color(p.text))
}

/// "2 kişi, 3 bot".
fn count_line(chat: &Chat) -> String {
    let g = chat.group.as_ref().expect("a group chat");
    format!("{} kişi, {} bot", g.people.len() + 1, g.bots.len())
}

/// The list's section of group chats, over the bots: a row for each, and a line to make a new one.
pub(crate) fn section(s: &Host, p: &Pal) -> El {
    let mut list = col().key("group-section").w_full().gap(0.0);
    list = list.child(
        row()
            .key("section-groups")
            .px(16.0)
            .pt(12.0)
            .pb(4.0)
            .gap(6.0)
            .center_y()
            .child(text("Grup sohbetleri").font(style(13.0, 600.0)).color(p.muted).truncate().shrink().min_w(0.0))
            .child(spacer())
            .child(
                el().key("new-group")
                    .role("button")
                    .label("Yeni grup sohbeti")
                    .w(24.0)
                    .h(24.0)
                    .radius(12.0)
                    .center()
                    .hover(shell::soft(p))
                    .child(icon(&shell::PLUS, 14.0).color(p.muted))
                    .on_press_tx(|s: &mut Host, tx: &mut Tx| {
                        s.open_group_form(None);
                        tx.focus("group-title-input", false);
                    }),
            ),
    );
    for chat in chats(s) {
        let selected = s.screen == Screen::Chat && s.chat.as_deref() == Some(chat.id.as_str());
        let unread = s.unread(&chat.id);
        let working = chat.running_turn.is_some() || s.store.live(&chat.id).is_some();
        let last = s.store.messages(&chat.id).last();
        let words = last
            .map(|m| {
                let who = match &m.author {
                    protocol::Author::Person { name, .. } | protocol::Author::Bot { name, .. } => format!("{name}: "),
                    _ => String::new(),
                };
                let text: String = m.parts.iter().filter_map(|p| if let protocol::Part::Text { text } = p { Some(text.as_str()) } else { None }).collect::<Vec<_>>().join(" ");
                format!("{who}{}", text.split_whitespace().collect::<Vec<_>>().join(" "))
            })
            .filter(|w| !w.trim().is_empty())
            .unwrap_or_else(|| count_line(chat));
        let mut mark = el()
            .key("group-mark")
            .w(38.0)
            .h(38.0)
            .radius(19.0)
            .fill(p.layer3)
            .center()
            .child(icon(&shell::USERS, 20.0).color(p.text));
        if working {
            mark = mark.child(el().key("working").pin(None, None, Some(-2.0), Some(-2.0)).w(12.0).h(12.0).radius(6.0).fill(hex("#10b981")).border(2.0, p.bg_deep));
        }
        let id = chat.id.clone();
        list = list.child(
            row()
                .key(format!("group-{}", chat.id))
                .role("button")
                .label(chat.title.clone())
                .w_full()
                .px(12.0)
                .py(6.0)
                .gap(12.0)
                .radius(16.0)
                .center_y()
                .fill(if selected { p.layer3 } else { rune::Color::TRANSPARENT })
                .hover(if selected { p.layer3 } else { p.layer2 })
                .child(mark)
                .child(
                    col()
                        .key("words")
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(1.0)
                        .child(
                            row()
                                .key("name-line")
                                .w_full()
                                .gap(8.0)
                                .center_y()
                                .child(text(chat.title.clone()).font(style(15.0, 600.0)).color(p.text).truncate().shrink().min_w(0.0))
                                .child(spacer())
                                .children(last.map(|m| {
                                    text(shell::short_time(m.created_at, s.now_ms))
                                        .font(style(13.0, if unread { 600.0 } else { 400.0 }))
                                        .color(if unread { p.text } else { p.muted })
                                })),
                        )
                        .child(
                            row()
                                .key("preview")
                                .w_full()
                                .gap(8.0)
                                .center_y()
                                .child(
                                    text(words)
                                        .font(style(14.0, if unread { 500.0 } else { 400.0 }))
                                        .color(if unread { p.text } else { p.muted })
                                        .truncate()
                                        .shrink()
                                        .min_w(0.0)
                                        .grow(1.0),
                                )
                                .children(unread.then(|| el().key("unread").w(10.0).h(10.0).radius(5.0).fill(hex("#0ea5e9")))),
                        ),
                )
                .on_press(move |s: &mut Host| s.select(&id)),
        );
    }
    list
}

/// The middle of the chat's header: the group's name and who is in it; pressed, it shows or hides the members.
pub(crate) fn chip(s: &Host, p: &Pal, chat: &Chat) -> El {
    row()
        .key("group-chip")
        .role("button")
        .label(format!("{} üyeleri", chat.title))
        .h(40.0)
        .min_w(0.0)
        .shrink()
        .pl(6.0)
        .pr(12.0)
        .gap(8.0)
        .radius(20.0)
        .center_y()
        .fill(if s.panel_open { p.layer3 } else { p.layer1 })
        .border(1.0, p.border)
        .hover(p.layer2)
        .child(el().key("group-icon").w(28.0).h(28.0).radius(14.0).fill(p.layer3).center().child(icon(&shell::USERS, 16.0).color(p.text)))
        .child(text(chat.title.clone()).font(style(15.0, 600.0)).color(p.text).truncate().shrink().min_w(0.0))
        .child(text(count_line(chat)).font(style(14.0, 400.0)).color(p.muted).truncate().shrink().min_w(0.0))
        .on_press(|s: &mut Host| s.panel_open = !s.panel_open)
}

/// The members beside the chat: the owner, the other people, the bots, and what the person may do about it.
pub(crate) fn panel(s: &Host, p: &Pal) -> Option<El> {
    let chat = open(s)?;
    let info = chat.group.as_ref()?;
    let mine = owns(s, chat);
    let title = |key: &str, words: &str| el().key(key.to_owned()).pt(12.0).pb(4.0).child(text(words.to_owned()).font(style(13.0, 600.0)).color(p.muted));
    let mut list = col().key("group-panel-list").w_full().px(16.0).pb(16.0).gap(2.0);
    list = list.child(title("t-people", "Kişiler"));
    let line = |key: String, lead: El, name: &str, note: Option<&str>| {
        row()
            .key(key)
            .w_full()
            .min_h(40.0)
            .gap(10.0)
            .center_y()
            .child(lead)
            .child(text(name.to_owned()).font(style(14.0, 500.0)).color(p.text).truncate().shrink().min_w(0.0))
            .children(note.map(|n| text(n.to_owned()).font(style(13.0, 400.0)).color(p.muted)))
    };
    list = list.child(line(format!("member-{}", info.owner.id), person_face(p, &info.owner.name, 28.0), &info.owner.name, Some("sahibi")));
    for person in &info.people {
        list = list.child(line(format!("member-{}", person.id), person_face(p, &person.name, 28.0), &person.name, None));
    }
    list = list.child(title("t-bots", "Botlar"));
    for bot in &info.bots {
        list = list.child(line(format!("bot-{}", bot.id), face(bot, 28.0), &bot.name, None));
    }
    list = list.child(
        el().key("group-hint").w_full().pt(12.0).child(
            text("Bir mesajda @Ad yazarak hangi botun cevaplayacağını seçin. Kimseyi anmayan mesajı, sohbette tek bot yoksa kimse cevaplamaz.")
                .font(type_::LABEL)
                .color(p.muted)
                .wrap(),
        ),
    );
    let id = chat.id.clone();
    let mut actions = col().key("group-actions").w_full().px(16.0).pb(16.0).gap(8.0);
    if mine {
        let edit = id.clone();
        actions = actions
            .child(button(p, "group-edit", "Üyeleri düzenle", Variant::Neutral, None, true).on_press_tx(move |s: &mut Host, tx: &mut Tx| {
                s.open_group_form(Some(edit.clone()));
                tx.focus("group-title-input", false);
            }))
            .child(button(p, "group-delete", "Sohbeti sil", Variant::Neutral, None, true).on_press(move |s: &mut Host| s.ask_leave_group(&id, true)));
    } else {
        actions = actions.child(button(p, "group-leave", "Sohbetten ayrıl", Variant::Neutral, None, true).on_press(move |s: &mut Host| s.ask_leave_group(&id, false)));
    }
    Some(
        col()
            .key("right-panel")
            .w(shell::PANEL_W)
            .h_full()
            .fill(p.bg_base)
            .border_sides([0.0, 0.0, 0.0, 1.0], p.border_muted)
            .child(
                col()
                    .key("group-panel-head")
                    .w_full()
                    .items_center()
                    .gap(6.0)
                    .pt(28.0)
                    .px(20.0)
                    .child(el().key("group-big").w(72.0).h(72.0).radius(36.0).fill(p.layer3).center().child(icon(&shell::USERS, 36.0).color(p.text)))
                    .child(text(chat.title.clone()).font(style(20.0, 600.0)).color(p.text).wrap().align(rune::Align::Center))
                    .child(text(count_line(chat)).font(style(14.0, 400.0)).color(p.muted)),
            )
            .child(list)
            .child(actions),
    )
}

impl Host {
    /// Opens the page: empty, to make a group chat, or filled with a chat's members, to change them.
    pub(crate) fn open_group_form(&mut self, chat: Option<String>) {
        self.mark_seen();
        let mut form = Form { chat: chat.clone(), ..Default::default() };
        if let Some(c) = chat.as_deref().and_then(|id| self.store.chats().iter().find(|c| c.id == id)) {
            form.title = TextEdit::new(c.title.clone());
            if let Some(g) = &c.group {
                form.bots = g.bots.iter().map(|b| b.id.clone()).collect();
                form.people = g.people.iter().map(|x| x.id.clone()).collect();
            }
        } else if let Some(bot) = self.store.bots().iter().find(|b| b.archived != Some(true)) {
            // A chat of one bot answers everything said in it, so a new group starts with the first bot ticked.
            form.bots.push(bot.id.clone());
        }
        self.group = form;
        self.screen = Screen::Group(chat);
        self.account_menu = false;
        self.chats_menu = false;
        self.model_menu = None;
        self.said = None;
    }

    fn toggle(list: &mut Vec<String>, id: &str) {
        match list.iter().position(|x| x == id) {
            Some(at) => {
                list.remove(at);
            }
            None => list.push(id.to_owned()),
        }
    }

    /// Makes the group chat written on the page, or sends who is in the one it shows.
    fn save_group(&mut self) {
        let f = &self.group;
        if f.busy {
            return;
        }
        let title = f.title.text.trim().to_owned();
        if f.chat.is_none() && title.is_empty() {
            self.group.error = Some("Sohbete bir ad verin.".into());
            return;
        }
        if f.bots.is_empty() {
            self.group.error = Some("En az bir bot seçin.".into());
            return;
        }
        let (bots, people, chat, api) = (f.bots.clone(), f.people.clone(), f.chat.clone(), self.api.clone());
        let renamed = chat.as_deref().and_then(|id| self.store.chats().iter().find(|c| c.id == id)).is_some_and(|c| c.title != title) && !title.is_empty();
        self.group.busy = true;
        self.group.error = None;
        self.spawn(async move {
            let made = match &chat {
                None => api.create_group_chat(&protocol::CreateGroupChat { title, bots, people }).await,
                Some(id) => {
                    let set = api.set_group_members(id, &protocol::SetGroupMembers { bots, people }).await;
                    match set {
                        Ok(c) if renamed => api.rename_chat(&c.id, &title).await,
                        other => other,
                    }
                }
            };
            Some(match made {
                Ok(chat) => Incoming::Opened(chat),
                Err(e) => Incoming::Panel(Loaded::GroupRefused(format!("{e:#}"))),
            })
        });
    }

    /// The server refused the page: the button works again, and the reason shows over the page.
    pub(crate) fn group_refused(&mut self, why: String) {
        self.group.busy = false;
        self.group.error = Some(why);
    }

    /// Asks before the owner deletes the group chat for everyone, or a member leaves it.
    pub(crate) fn ask_leave_group(&mut self, chat: &str, delete: bool) {
        let (title, words, yes) = if delete {
            ("Grup sohbetini sil", "Sohbet ve bütün mesajları herkes için silinsin mi? Bu geri alınamaz.", "Sil")
        } else {
            ("Sohbetten ayrıl", "Bu grup sohbetinden ayrılırsanız onu artık göremezsiniz. Sahibi sizi yeniden ekleyebilir.", "Ayrıl")
        };
        self.asking = Some(crate::ui::Ask::Yes { title: title.into(), words: words.into(), yes, then: crate::ui::YesFor::LeaveGroupChat(chat.to_owned()) });
    }
}

/// The page that makes a group chat or changes who is in one.
pub(crate) fn view(s: &Host, p: &Pal) -> El {
    let f = &s.group;
    let editing = f.chat.is_some();
    let mine = f.chat.as_deref().and_then(|id| s.store.chats().iter().find(|c| c.id == id)).is_none_or(|c| owns(s, c));
    let me = s.me.as_ref().map(|m| m.id.as_str());
    let bots: Vec<&protocol::Bot> = s.store.bots().iter().filter(|b| b.archived != Some(true) && b.paused != Some(true) || f.bots.contains(&b.id)).collect();
    let people: Vec<&protocol::PersonInfo> = s.people.iter().filter(|x| Some(x.id.as_str()) != me).collect();
    let toggle_row = |key: String, lead: El, name: String, on: bool, flip: Box<dyn Fn(&mut Host) + Send + Sync>| {
        row()
            .key(key)
            .role("checkbox")
            .label(name.clone())
            .w_full()
            .min_h(52.0)
            .px(16.0)
            .py(8.0)
            .gap(12.0)
            .center_y()
            .hover(shell::soft(p))
            .child(lead)
            .child(text(name).font(style(15.0, 500.0)).color(p.text).truncate().shrink().min_w(0.0))
            .child(spacer())
            .child(shell::switch(p, "group-switch", on))
            .on_press(move |s: &mut Host| flip(s))
    };
    let mut sections = vec![];
    if !mine {
        sections.push(crate::botpage::note(p, "note-readonly", "Üyeleri yalnızca sohbeti kuran kişi değiştirir."));
    }
    if let Some(why) = &f.error {
        sections.push(crate::botpage::note(p, "group-error", why));
    }
    sections.push(
        crate::botpage::labelled(p, "title", "Ad", None).child(crate::botpage::input(p, "group-title", "Ad", "Örn. Ürün ekibi", &f.title, false, |s| &mut s.group.title)),
    );
    sections.push(crate::botpage::section_title(p, "t-bots", "Botlar"));
    sections.push(
        text("Cevap veren botlar. Her biri kendi modeliyle ve kendi yönergeleriyle çalışır; mesajda @Ad ile seçilir. Sohbette, sizin botunuzun araçları, hafızası ve hesapları kullanılmaz.")
            .font(type_::LABEL)
            .color(p.muted)
            .wrap(),
    );
    let mut list = col().key("group-bots").w_full().radius(16.0).border(1.0, p.border);
    for (i, bot) in bots.iter().enumerate() {
        if i > 0 {
            list = list.child(el().key(format!("rule-{}", bot.id)).w_full().h(1.0).fill(p.border));
        }
        let id = bot.id.clone();
        let lead = face(&GroupBot { id: bot.id.clone(), name: bot.name.clone(), avatar: bot.avatar.clone(), color: bot.color.clone() }, 28.0);
        let on = f.bots.contains(&id);
        let flip: Box<dyn Fn(&mut Host) + Send + Sync> = if mine { Box::new(move |s: &mut Host| Host::toggle(&mut s.group.bots, &id)) } else { Box::new(|_| {}) };
        list = list.child(toggle_row(format!("gbot-{}", bot.id), lead, bot.name.clone(), on, flip));
    }
    sections.push(list);
    sections.push(crate::botpage::section_title(p, "t-people", "Kişiler"));
    if people.is_empty() {
        sections.push(panels::faint(p, "Sunucuda başka kişi yok; Ayarlar > Kişiler bölümünden kişi eklenebilir. Tek başınıza da botlarla grup kurabilirsiniz."));
    } else {
        sections.push(text("Sohbeti görür ve içine yazarlar; bot ekleyip çıkaramazlar.").font(type_::LABEL).color(p.muted).wrap());
        let mut list = col().key("group-people").w_full().radius(16.0).border(1.0, p.border);
        for (i, x) in people.iter().enumerate() {
            if i > 0 {
                list = list.child(el().key(format!("rule-{}", x.id)).w_full().h(1.0).fill(p.border));
            }
            let id = x.id.clone();
            let on = f.people.contains(&id);
            let flip: Box<dyn Fn(&mut Host) + Send + Sync> = if mine { Box::new(move |s: &mut Host| Host::toggle(&mut s.group.people, &id)) } else { Box::new(|_| {}) };
            list = list.child(toggle_row(format!("gperson-{}", x.id), person_face(p, &x.name, 28.0), x.name.clone(), on, flip));
        }
        sections.push(list);
    }
    let save = mine.then(|| button(p, "group-save", if editing { "Kaydet" } else { "Oluştur" }, Variant::Submit, None, !f.busy).on_press(|s: &mut Host| s.save_group()));
    let heading = if editing { "Grup sohbeti üyeleri" } else { "Yeni grup sohbeti" };
    let header = row()
        .key("bot-page-header")
        .w_full()
        .h(shell::TOP_ROW)
        .px(12.0)
        .gap(8.0)
        .center_y()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border_muted)
        .window_drag()
        .child(crate::botpage::round(p, "group-back", &shell::CHEVRON_LEFT, "Geri").on_press(|s: &mut Host| s.leave_group_form()))
        .child(text(heading).font(style(16.0, 600.0)).color(p.text).truncate().shrink().min_w(0.0).grow(1.0))
        .children(save);
    crate::botpage::page(s, p, header, sections)
}

impl Host {
    /// Back to the chat that was open.
    pub(crate) fn leave_group_form(&mut self) {
        self.said = None;
        self.screen = Screen::Chat;
        if self.chat.is_none()
            && let Some(id) = self.store.chats().first().map(|c| c.id.clone())
        {
            self.select(&id);
        }
    }
}

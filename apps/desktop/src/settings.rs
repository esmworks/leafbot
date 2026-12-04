//! The settings over the whole window: on the left the sections in a few short groups with a search over them, on
//! the right the section picked. A long single page made each part hard to find; a list of named sections lets the
//! person go straight to one and keeps each page short.

use crate::panels::{self, Screen, Tab};
use crate::{Host, shell};
use rune::tok::type_;
use rune::{Color, El, Icon, ScrollSpec, TextEdit, TextStyle, col, el, icon, row, text, text_input};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

const NAV_W: f32 = 256.0;
const PAGE_W: f32 = 768.0;

/// A section: what it is, its name, the group it sits in, its icon and other words that find it.
pub(crate) struct Section {
    pub(crate) tab: Tab,
    pub(crate) name: &'static str,
    group: &'static str,
    icon: &'static Icon,
    words: &'static str,
}

pub(crate) const SECTIONS: &[Section] = &[
    Section { tab: Tab::Profile, name: "Profil", group: "", icon: &shell::USER_ROUND, words: "ad isim rol hesap" },
    Section {
        tab: Tab::General,
        name: "Genel",
        group: "",
        icon: &shell::SLIDERS,
        words: "tema koyu açık görünüm kısayol",
    },
    Section {
        tab: Tab::Providers,
        name: "Sağlayıcılar",
        group: "Yapay zekâ",
        icon: &shell::CPU,
        words: "pi model anahtar api openai anthropic openrouter",
    },
    Section {
        tab: Tab::Memory,
        name: "Hafıza",
        group: "Yapay zekâ",
        icon: &shell::BRAIN,
        words: "not hakkımda bağlam",
    },
    Section {
        tab: Tab::Routines,
        name: "Rutinler",
        group: "Botlar",
        icon: &shell::CLOCK,
        words: "zamanlama saat her gün",
    },
    Section { tab: Tab::Groups, name: "Gruplar", group: "Botlar", icon: &shell::FOLDER, words: "klasör alan düzen" },
    Section {
        tab: Tab::People,
        name: "Kişiler",
        group: "Kişiler ve erişim",
        icon: &shell::USERS,
        words: "davet üye rol",
    },
    Section {
        tab: Tab::Connection,
        name: "Bağlantı",
        group: "Sunucu",
        icon: &shell::LINK,
        words: "telefon qr eşle cihaz oturum adres",
    },
    Section { tab: Tab::About, name: "Hakkında", group: "Sunucu", icon: &shell::INFO, words: "sürüm lisans" },
];

/// The section of that name, for opening one from the command line.
pub fn tab_named(name: &str) -> Option<Tab> {
    SECTIONS.iter().find(|x| x.name.eq_ignore_ascii_case(name)).map(|x| x.tab)
}

/// Whether a section's name or its words hold every word typed, case and Turkish dots aside.
fn matches(section: &Section, find: &str) -> bool {
    // `İ` is folded before lowering, which would turn it into an `i` with a combining dot.
    let fold = |s: &str| s.replace(['İ', 'I'], "i").to_lowercase().replace('ı', "i");
    let hay = fold(&format!("{} {}", section.name, section.words));
    fold(find).split_whitespace().all(|w| hay.contains(w))
}

pub fn window(s: &Host, p: &Pal, leading: f32) -> El {
    row().key("settings").w_full().h_full().fill(p.bg_base).child(nav(s, p, leading)).child(page(s, p, leading))
}

fn nav(s: &Host, p: &Pal, leading: f32) -> El {
    let f = &s.settings;
    let back = row()
        .key("settings-close")
        .role("button")
        .label("Uygulamaya dön")
        .h(36.0)
        .pl(8.0)
        .pr(12.0)
        .gap(4.0)
        .radius(10.0)
        .center_y()
        .hover(p.layer2)
        .child(icon(&shell::CHEVRON_LEFT, 20.0).color(p.text))
        .child(text("Ayarlar").font(TextStyle::new(16.0, 600.0)).color(p.text))
        .on_press(|s: &mut Host| s.screen = Screen::Chat);
    let search = el()
        .key("settings-find")
        .w_full()
        .h(32.0)
        .px(14.0)
        .radius(16.0)
        .center_y()
        .fill(p.layer2)
        .border(1.0, p.border_muted)
        .child(
            text_input(&f.find, type_::BODY)
                .key("settings-find-input")
                .label("Ayarlarda ara")
                .single_line()
                .grow(1.0)
                .color(p.text)
                .placeholder("Ayarlarda ara", p.faint)
                .on_edit(|s: &mut Host| &mut s.settings.find)
                .on_submit(|s: &mut Host, _| {
                    let find = s.settings.find.text.clone();
                    if let Some(first) = SECTIONS.iter().find(|x| matches(x, &find)) {
                        s.open_tab(first.tab);
                    }
                }),
        );
    let top = col()
        .key("settings-top")
        .w_full()
        .px(12.0)
        .gap(4.0)
        // Room for the window buttons when they are drawn over the content.
        .child(el().key("settings-drag").w_full().h(drag_h(leading)).window_drag())
        .child(row().key("settings-title").pb(12.0).child(back))
        .child(el().key("settings-find-place").w_full().pb(8.0).child(search));
    let find = f.find.text.as_str();
    let mut list = col().key("settings-sections").w_full().px(12.0).pb(12.0).gap(4.0);
    let mut last_group = "";
    for x in SECTIONS.iter().filter(|x| matches(x, find)) {
        if !x.group.is_empty() && x.group != last_group {
            list = list.child(
                el().key(format!("settings-group-{}", x.group))
                    .px(12.0)
                    .pt(16.0)
                    .pb(4.0)
                    .child(text(x.group).font(TextStyle::new(12.0, 500.0)).color(p.muted)),
            );
        }
        last_group = x.group;
        let on = f.tab == x.tab;
        let tab = x.tab;
        list = list.child(
            row()
                .key(format!("settings-tab-{}", x.name))
                .role("button")
                .label(x.name)
                .w_full()
                .px(12.0)
                .py(8.0)
                .gap(12.0)
                .radius(12.0)
                .center_y()
                .fill(if on { p.layer3 } else { Color::TRANSPARENT })
                .hover(if on { p.layer3 } else { p.layer2 })
                .child(icon(x.icon, 16.0).color(p.text))
                .child(text(x.name).font(TextStyle::new(14.0, if on { 500.0 } else { 400.0 })).color(p.text))
                .on_press(move |s: &mut Host| s.open_tab(tab)),
        );
    }
    if !SECTIONS.iter().any(|x| matches(x, find)) {
        list = list.child(el().key("settings-none").px(12.0).pt(8.0).child(text("Eşleşen ayar yok.").color(p.muted)));
    }
    col()
        .key("settings-nav")
        .w(NAV_W)
        .h_full()
        .fill(p.bg_deep)
        .border_sides([0.0, 1.0, 0.0, 0.0], p.border_muted)
        .child(top)
        .child(
            el().key("settings-nav-scroll").w_full().grow(1.0).scroll(ScrollSpec { stick_bottom: false }).child(list),
        )
}

/// The strip at the top of both columns that drags the window; taller where the window buttons are drawn over it,
/// the same on both sides so the page's title lines up with the list's.
fn drag_h(leading: f32) -> f32 {
    if leading > 0.0 { 48.0 } else { 12.0 }
}

fn page(s: &Host, p: &Pal, leading: f32) -> El {
    let f = &s.settings;
    let name = SECTIONS.iter().find(|x| x.tab == f.tab).map_or("", |x| x.name);
    let mut body =
        col().key(format!("settings-page-{name}")).w_full().max_w(PAGE_W).px(32.0).pt(8.0).pb(48.0).gap(6.0).child(
            el().key("settings-heading").pb(18.0).child(text(name).font(TextStyle::new(24.0, 600.0)).color(p.text)),
        );
    if let Some(said) = &s.said {
        body = body.child(
            el().key("said")
                .w_full()
                .px(12.0)
                .py(8.0)
                .radius(10.0)
                .fill(p.layer2)
                .child(text(said.clone()).color(p.muted).wrap()),
        );
    }
    let sections = match f.tab {
        Tab::Profile => profile(s, p),
        Tab::General => general(s, p),
        Tab::Providers => panels::providers(s, p),
        Tab::Memory => {
            let mut out = vec![panels::faint(p, "Bütün botlarınız bunları bilir.")];
            out.extend(panels::notes(s, p, None));
            out
        }
        Tab::Routines => routines(s, p),
        Tab::Groups => groups(s, p),
        Tab::People => panels::people(s, p),
        Tab::Connection => panels::connection(s, p),
        Tab::About => about(s, p),
    };
    col()
        .key("settings-main")
        .grow(1.0)
        .min_w(0.0)
        .h_full()
        .child(el().key("settings-main-drag").w_full().h(drag_h(leading)).window_drag())
        .child(
            el().key("settings-scroll")
                .w_full()
                .grow(1.0)
                .min_h(0.0)
                .scroll(ScrollSpec { stick_bottom: false })
                .child(col().key("settings-center").w_full().items_center().child(body.children(sections))),
        )
}

/// A card that holds a few rows, as a section's parts are drawn.
fn card(p: &Pal, key: &str, rows: Vec<El>) -> El {
    col().key(key.to_owned()).w_full().px(16.0).py(8.0).radius(16.0).fill(p.layer1).border(1.0, p.border).children(rows)
}

fn role_words(role: &protocol::account::Role) -> &'static str {
    match role {
        protocol::account::Role::Owner => "Sahibi",
        protocol::account::Role::Admin => "Yönetici",
        _ => "Üye",
    }
}

fn profile(s: &Host, p: &Pal) -> Vec<El> {
    let Some(me) = &s.me else { return vec![panels::faint(p, "Bağlanıyor…")] };
    let initials: String =
        me.name.split_whitespace().filter_map(|w| w.chars().next()).take(2).collect::<String>().to_uppercase();
    let role = s.people.iter().find(|x| x.id == me.id).map_or("", |x| role_words(&x.role));
    let mine = s.store.bots().iter().filter(|b| b.owner.as_deref().is_none_or(|o| o == me.id)).count();
    vec![card(
        p,
        "profile-card",
        vec![
            row()
                .key("profile-row")
                .w_full()
                .py(8.0)
                .gap(16.0)
                .center_y()
                .child(
                    el().key("profile-initials")
                        .w(64.0)
                        .h(64.0)
                        .radius(32.0)
                        .fill(p.layer3)
                        .center()
                        .child(text(initials).font(TextStyle::new(22.0, 600.0)).color(p.text)),
                )
                .child(
                    col()
                        .key("profile-words")
                        .gap(2.0)
                        .child(text(me.name.clone()).font(TextStyle::new(20.0, 600.0)).color(p.text))
                        .child(text(format!("{role} · {mine} bot")).color(p.muted)),
                ),
        ],
    )]
}

fn general(s: &Host, p: &Pal) -> Vec<El> {
    let theme = panels::line("theme".into())
        .child(text("Görünüm").color(p.text).grow(1.0))
        .child(panels::choice(p, "theme-dark", "Koyu", s.dark).on_press(|s: &mut Host| s.set_theme(true)))
        .child(panels::choice(p, "theme-light", "Açık", !s.dark).on_press(|s: &mut Host| s.set_theme(false)));
    let key = |k: &str, what: &str| {
        panels::line(format!("key-{k}")).child(text(what.to_owned()).color(p.text).grow(1.0)).child(
            el().key("key-cap")
                .px(8.0)
                .py(2.0)
                .radius(6.0)
                .border(1.0, p.border)
                .child(text(k.to_owned()).font(type_::LABEL).color(p.muted)),
        )
    };
    vec![
        card(p, "general-look", vec![theme]),
        panels::title(p, "t-keys", "Kısayollar"),
        card(p, "general-keys", vec![key("⌘K", "Sohbet bul"), key("⌘,", "Ayarlar"), key("Esc", "Geri dön")]),
    ]
}

/// Every routine of the person's bots, each with its bot, its schedule, a run button and its switch.
fn routines(s: &Host, p: &Pal) -> Vec<El> {
    // An archived bot's routines do not run (the server skips them) and come back with it.
    let archived = |r: &&protocol::Routine| s.store.bots().iter().any(|b| b.id == r.bot && b.archived == Some(true));
    let mut list: Vec<&protocol::Routine> = s.store.routines().iter().filter(|r| !archived(r)).collect();
    list.sort_by_key(|r| (!r.enabled, r.next_run_at.unwrap_or(i64::MAX)));
    if list.is_empty() {
        return vec![panels::faint(p, "Rutin yok. Bir botun panelinden ekleyebilirsiniz.")];
    }
    let mut out = vec![panels::faint(p, "Botların kendi kendine çalıştığı işler, sıradaki en üstte.")];
    for r in list {
        let bot = s.store.bots().iter().find(|b| b.id == r.bot);
        let who = bot.map_or("?", |b| b.name.as_str());
        let (run, toggle, open, page, bot_id) =
            (r.id.clone(), r.id.clone(), r.bot.clone(), r.id.clone(), r.bot.clone());
        let mut face = el().key("routine-face").w(32.0).h(32.0);
        if let Some(b) = bot {
            face = face.child(shell::avatar(b, 32.0));
        }
        out.push(
            row()
                .key(format!("routine-{}", r.id))
                .w_full()
                .px(14.0)
                .py(10.0)
                .gap(12.0)
                .radius(16.0)
                .center_y()
                .fill(p.layer1)
                .border(1.0, p.border)
                .child(face)
                .child(
                    col()
                        .key("routine-words")
                        .role("button")
                        .label(format!("{} rutinini aç", r.name))
                        .grow(1.0)
                        .min_w(0.0)
                        .on_press(move |s: &mut Host| s.open_routine(Some(&page), &bot_id))
                        .child(text(r.name.clone()).font(TextStyle::new(15.0, 500.0)).color(p.text).truncate())
                        .child(
                            text(format!("{who} · {}", panels::schedule_words(&r.schedule)))
                                .font(TextStyle::new(13.0, 400.0))
                                .color(p.muted)
                                .truncate(),
                        ),
                )
                .child(
                    button(p, &format!("routine-open-{}", r.id), "Bot", Variant::GhostMuted, None, true)
                        .on_press(move |s: &mut Host| s.open_bot(&open)),
                )
                .child(
                    el().key("routine-run")
                        .role("button")
                        .label("Şimdi çalıştır")
                        .w(32.0)
                        .h(32.0)
                        .radius(16.0)
                        .center()
                        .hover(p.layer3)
                        .child(icon(&shell::PLAY, 16.0).color(p.text))
                        .on_press(move |s: &mut Host| s.routine(run.clone(), "run")),
                )
                .child(
                    shell::switch(p, &format!("routine-on-{}", r.id), r.enabled)
                        .on_press(move |s: &mut Host| s.routine(toggle.clone(), "toggle")),
                ),
        );
    }
    out
}

/// The person's groups, a new one, and which group each of their bots is in.
fn groups(s: &Host, p: &Pal) -> Vec<El> {
    let me = s.me.as_ref().map(|m| m.id.as_str());
    let mine: Vec<&protocol::Bot> = s
        .store
        .bots()
        .iter()
        .filter(|b| b.archived != Some(true) && b.owner.as_deref().is_none_or(|o| Some(o) == me))
        .collect();
    let mut out =
        vec![panels::faint(p, "Gruplar bot listesini bölümlere ayırır. Bir grup silinince botları grupsuz kalır.")];
    let mut rows = Vec::new();
    for g in s.store.groups() {
        let n = mine.iter().filter(|b| b.group.as_deref() == Some(g.id.as_str())).count();
        let id = g.id.clone();
        rows.push(
            panels::line(format!("group-{}", g.id))
                .child(icon(&shell::FOLDER, 16.0).color(p.muted))
                .child(text(g.name.clone()).color(p.text).grow(1.0))
                .child(panels::faint(p, format!("{n} bot")))
                .child(
                    button(p, &format!("group-del-{}", g.id), "Sil", Variant::GhostMuted, None, true)
                        .on_press(move |s: &mut Host| s.delete_group(id.clone())),
                ),
        );
    }
    if rows.is_empty() {
        rows.push(panels::faint(p, "Henüz grup yok."));
    }
    out.push(card(p, "groups-card", rows));
    out.push(
        row()
            .key("group-new")
            .w_full()
            .gap(8.0)
            .items_end()
            .pt(4.0)
            .child(el().key("group-new-field").grow(1.0).child(panels::field(
                p,
                "group-name",
                "Yeni grup",
                &s.settings.group_name,
                false,
                |s| &mut s.settings.group_name,
            )))
            .child(button(p, "group-add", "Ekle", Variant::Neutral, None, true).on_press(|s: &mut Host| s.add_group())),
    );
    if !mine.is_empty() {
        out.push(panels::title(p, "t-bot-groups", "Botların grupları"));
        let mut rows = Vec::new();
        for b in mine {
            let mut r = panels::line(format!("bot-group-{}", b.id))
                .child(el().key("face").w(24.0).h(24.0).child(shell::avatar(b, 24.0)))
                .child(text(b.name.clone()).color(p.text).w(128.0).truncate());
            let (none_id, current) = (b.id.clone(), b.group.clone());
            // The choices wrap onto more lines instead of running past the card once there are many groups.
            let mut pills = row().key("pills").grow(1.0).shrink().flex_wrap().gaps(6.0, 6.0).child(
                panels::choice(p, "group-none", "Özel", current.is_none())
                    .on_press(move |s: &mut Host| s.move_bot(none_id.clone(), None)),
            );
            for g in s.store.groups() {
                let (bot, group) = (b.id.clone(), g.id.clone());
                let on = current.as_deref() == Some(g.id.as_str());
                pills = pills.child(
                    panels::choice(p, &format!("group-{}", g.id), &g.name, on)
                        .on_press(move |s: &mut Host| s.move_bot(bot.clone(), Some(group.clone()))),
                );
            }
            r = r.child(pills);
            rows.push(r);
        }
        out.push(card(p, "bot-groups-card", rows));
    }
    // An archived bot is out of the list but keeps everything; here it comes back.
    let archived: Vec<&protocol::Bot> = s
        .store
        .bots()
        .iter()
        .filter(|b| b.archived == Some(true) && b.owner.as_deref().is_none_or(|o| Some(o) == me))
        .collect();
    if !archived.is_empty() {
        out.push(panels::title(p, "t-archived", "Arşivlenen botlar"));
        let mut rows = Vec::new();
        for b in archived {
            let id = b.id.clone();
            rows.push(
                panels::line(format!("archived-{}", b.id))
                    .child(el().key("face").w(24.0).h(24.0).child(shell::avatar(b, 24.0)))
                    .child(text(b.name.clone()).color(p.text).grow(1.0).truncate())
                    .child(
                        button(p, &format!("restore-{}", b.id), "Geri getir", Variant::Neutral, None, true)
                            .on_press(move |s: &mut Host| s.restore_bot(id.clone())),
                    ),
            );
        }
        out.push(card(p, "archived-card", rows));
    }
    out
}

fn about(s: &Host, p: &Pal) -> Vec<El> {
    let row_of = |k: &str, label: &str, value: String| {
        panels::line(format!("about-{k}"))
            .child(text(label.to_owned()).color(p.text).grow(1.0))
            .child(text(value).color(p.muted))
    };
    vec![
        card(
            p,
            "about-card",
            vec![
                row_of("version", "Uygulama sürümü", env!("CARGO_PKG_VERSION").to_owned()),
                row_of("server", "Sunucu", s.endpoint.base.clone()),
                row_of("state", "Durum", if s.connected { "Bağlı".into() } else { "Bağlanıyor…".into() }),
            ],
        ),
        panels::faint(
            p,
            "Simgeler Lucide'dan (ISC ve MIT), bir bot yüzü open-bot-avatar'dan (MIT); lisans metinleri depodaki THIRD_PARTY_NOTICES.md dosyasında.",
        ),
    ]
}

/// Where the look chosen here is kept between runs: the app's own data folder, also when it talks to another server.
fn theme_file() -> std::path::PathBuf {
    client::local::default_data_dir().join("desktop-theme")
}

/// The look chosen in the settings before, if any.
pub fn saved_theme() -> Option<String> {
    std::fs::read_to_string(theme_file()).ok().map(|t| t.trim().to_owned())
}

impl Host {
    pub(crate) fn set_theme(&mut self, dark: bool) {
        self.dark = dark;
        let file = theme_file();
        let saved = file
            .parent()
            .map_or(Ok(()), std::fs::create_dir_all)
            .and_then(|_| std::fs::write(&file, if dark { "dark" } else { "light" }));
        if let Err(e) = saved {
            self.said = Some(format!("Görünüm kaydedilemedi, bir sonraki açılışta eskisine döner: {e}"));
        }
    }

    pub(crate) fn open_tab(&mut self, tab: Tab) {
        self.settings.tab = tab;
        self.said = None;
    }

    fn add_group(&mut self) {
        let name = self.settings.group_name.text.trim().to_owned();
        if name.is_empty() {
            self.said = Some("Grubun bir adı olmalı.".into());
            return;
        }
        self.settings.group_name = TextEdit::new("");
        let api = self.api.clone();
        self.job(async move {
            api.new_group(&name).await?;
            Ok(panels::Loaded::Said(format!("\"{name}\" grubu eklendi.")))
        });
    }

    fn delete_group(&self, id: String) {
        let api = self.api.clone();
        self.job(async move {
            api.delete_group(&id).await?;
            Ok(panels::Loaded::Said("Grup silindi; botları grupsuz kaldı.".into()))
        });
    }

    /// Puts a bot in a group, or in none (the server reads an empty group as none).
    fn move_bot(&self, bot: String, group: Option<String>) {
        let api = self.api.clone();
        self.job(async move {
            let change = protocol::UpdateBot { group: Some(group.unwrap_or_default()), ..Default::default() };
            api.update_bot(&bot, &change).await?;
            Ok(panels::Loaded::Said("Botun grubu değişti.".into()))
        });
    }
}

#[cfg(test)]
mod tests {
    use super::{SECTIONS, matches};

    #[test]
    fn the_search_finds_a_section_by_its_name_or_words_whatever_the_dots() {
        let found = |find: &str| SECTIONS.iter().filter(|x| matches(x, find)).map(|x| x.name).collect::<Vec<_>>();
        assert_eq!(found("KİŞİ"), ["Kişiler"]);
        assert_eq!(found("qr"), ["Bağlantı"]);
        assert_eq!(found("ISLEM"), Vec::<&str>::new());
        assert_eq!(found("").len(), SECTIONS.len());
    }
}

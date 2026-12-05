//! The settings over the whole window: on the left the sections in a few short groups with a search over them, on
//! the right the section picked. A long single page made each part hard to find; a list of named sections lets the
//! person go straight to one and keeps each page short.

use crate::text::t;
use crate::panels::{self, Screen, Tab};
use crate::ui::{self, Ask, YesFor};
use crate::{Host, shell};
use rune::tok::type_;
use rune::{Color, El, Icon, ScrollSpec, TextEdit, TextStyle, Tx, col, el, icon, row, spacer, text, text_input};
use rune_kit::{Select, SelectAppearance};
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
        words: "tema koyu açık sistem görünüm",
    },
    Section {
        tab: Tab::Providers,
        name: "Sağlayıcılar",
        group: "Yapay zekâ",
        icon: &shell::CPU,
        words: "codezal model anahtar api openai anthropic openrouter",
    },
    Section {
        tab: Tab::Memory,
        name: "Hafıza",
        group: "Yapay zekâ",
        icon: &shell::BRAIN,
        words: "not hakkımda bağlam",
    },
    Section {
        tab: Tab::Connections,
        name: "Bağlantılar",
        group: "Yapay zekâ",
        icon: &shell::PLUG,
        words: "mcp gmail e-posta posta sunucu araç oauth giriş jeton entegrasyon",
    },
    Section {
        tab: Tab::Vault,
        name: "Kasa",
        group: "Yapay zekâ",
        icon: &shell::KEY_ROUND,
        words: "anahtar api sır şifre parola gizli",
    },
    Section {
        tab: Tab::Routines,
        name: "Rutinler",
        group: "Botlar",
        icon: &shell::CLOCK,
        words: "zamanlama saat her gün",
    },
    Section {
        tab: Tab::Groups,
        name: "Alanlar ve klasörler",
        group: "Botlar",
        icon: &shell::FOLDER,
        words: "klasör alan grup arşiv düzen",
    },
    Section {
        tab: Tab::People,
        name: "Kişiler",
        group: "Kişiler ve erişim",
        icon: &shell::USERS,
        words: "davet üye rol",
    },
    Section {
        tab: Tab::Notices,
        name: "Bildirimler",
        group: "Kişiler ve erişim",
        icon: &shell::BELL,
        words: "bildirim telefon iphone sessize al canlı etkinlik push",
    },
    Section {
        tab: Tab::Usage,
        name: "Kullanım",
        group: "Sunucu",
        icon: &shell::CHART,
        words: "harcama maliyet fiyat dolar sınır limit token model fatura saat dilimi",
    },
    Section {
        tab: Tab::Connection,
        name: "Bağlantı",
        group: "Sunucu",
        icon: &shell::LINK,
        words: "telefon qr eşle cihaz oturum adres sunucular uzak sunucu ekle bu bilgisayar",
    },
    Section { tab: Tab::About, name: "Hakkında", group: "Sunucu", icon: &shell::INFO, words: "sürüm lisans" },
];

/// The section of that name, for opening one from the command line.
pub fn tab_named(name: &str) -> Option<Tab> {
    let name = name.to_lowercase();
    SECTIONS.iter().find(|x| x.name.to_lowercase().starts_with(&name)).map(|x| x.tab)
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
            col().key("settings-nav-scroll").w_full().grow(1.0).scroll(ScrollSpec { stick_bottom: false }).child(list),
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
    let mut body = col()
        .key(format!("settings-page-{name}"))
        .w_full()
        .max_w(PAGE_W)
        .px(32.0)
        .pt(8.0)
        .pb(48.0)
        .gap(32.0)
        .child(el().key("settings-heading").child(text(name).font(TextStyle::new(24.0, 600.0)).color(p.text)));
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
        Tab::Providers => providers(s, p),
        Tab::Memory => memory(s, p),
        Tab::Connections => crate::connect::connections(s, p),
        Tab::Vault => crate::connect::vault(s, p),
        Tab::Notices => crate::notices::section(s, p),
        Tab::Routines => routines(s, p),
        Tab::Groups => groups(s, p),
        Tab::People => people(s, p),
        Tab::Usage => crate::usage::section(s, p),
        Tab::Connection => connection(s, p),
        Tab::About => about(s, p),
    };
    col()
        .key("settings-main")
        .grow(1.0)
        .min_w(0.0)
        .h_full()
        .child(el().key("settings-main-drag").w_full().h(drag_h(leading)).window_drag())
        .child(
            col().key("settings-scroll")
                .w_full()
                .grow(1.0)
                .min_h(0.0)
                .scroll(ScrollSpec { stick_bottom: false })
                .child(col().key("settings-center").w_full().items_center().child(body.children(sections))),
        )
}

/// A part of a section: its title and a hint over a bordered box of rows, a line between each.
pub(crate) fn card(p: &Pal, key: &str, title: Option<&str>, hint: Option<String>, rows: Vec<El>) -> El {
    let mut out = col().key(key.to_owned()).w_full().gap(6.0);
    if let Some(t) = title {
        out = out.child(text(t.to_owned()).font(TextStyle::new(14.0, 500.0)).color(p.text));
    }
    if let Some(h) = hint {
        out = out.child(text(h).font(type_::LABEL).color(p.muted).wrap());
    }
    let mut boxed = col().key("box").w_full().radius(16.0).fill(p.layer1).border(1.0, p.border);
    for (i, r) in rows.into_iter().enumerate() {
        if i > 0 {
            boxed = boxed.child(el().key(format!("rule-{i}")).w_full().h(1.0).fill(p.border_muted));
        }
        boxed = boxed.child(r);
    }
    out.child(boxed)
}

/// A row of a card: what it is with a hint under it, and on the right what changes it.
pub(crate) fn item(p: &Pal, key: &str, lead: Option<El>, label: impl Into<String>, hint: Option<String>, controls: Vec<El>) -> El {
    let mut words = col().key("words").grow(1.0).min_w(0.0).gap(2.0).child(text(label.into()).color(p.text).wrap());
    if let Some(h) = hint {
        words = words.child(text(h).font(type_::LABEL).color(p.muted).wrap());
    }
    row()
        .key(key.to_owned())
        .w_full()
        .min_h(56.0)
        .px(16.0)
        .py(12.0)
        .gap(12.0)
        .center_y()
        .children(lead)
        .child(words)
        .children(controls)
}

/// A card's only row when it has nothing to list.
pub(crate) fn empty(p: &Pal, key: &str, words: &str) -> El {
    el().key(key.to_owned()).w_full().px(16.0).py(16.0).child(text(words.to_owned()).color(p.muted).wrap())
}

/// A value shown on the right of a row.
fn value(p: &Pal, words: impl Into<String>) -> El {
    text(words.into()).color(p.muted).truncate().max_w(320.0)
}

/// A small word beside a name, such as "siz".
pub(crate) fn tag(p: &Pal, key: &str, words: &str) -> El {
    el().key(key.to_owned())
        .px(8.0)
        .py(2.0)
        .radius(8.0)
        .fill(p.layer3)
        .child(text(words.to_owned()).font(type_::LABEL).color(p.muted))
}

fn initials(name: &str) -> String {
    name.split_whitespace().filter_map(|w| w.chars().next()).take(2).collect::<String>().to_uppercase()
}

/// A one-line field inside a row, sent with Enter or the button beside it.
fn inline_field(
    p: &Pal,
    key: &str,
    placeholder: &str,
    value: &TextEdit,
    get: fn(&mut Host) -> &mut TextEdit,
    submit: fn(&mut Host),
) -> El {
    el().key(format!("{key}-box"))
        .grow(1.0)
        .min_w(0.0)
        .px(12.0)
        .py(8.0)
        .radius(10.0)
        .fill(p.layer2)
        .border(1.0, p.border_muted)
        .child(
            text_input(value, type_::BODY)
                .key(format!("{key}-input"))
                .label(placeholder.to_owned())
                .single_line()
                .grow(1.0)
                .color(p.text)
                .placeholder(placeholder, p.faint)
                .on_edit(get)
                .on_submit(move |s: &mut Host, _| submit(s)),
        )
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
    let role = s.people.iter().find(|x| x.id == me.id).map_or("", |x| role_words(&x.role));
    let mine = s.store.bots().iter().filter(|b| b.owner.as_deref().is_none_or(|o| o == me.id)).count();
    let photo = el()
        .key("profile-initials")
        .w(56.0)
        .h(56.0)
        .radius(28.0)
        .fill(p.layer3)
        .center()
        .child(text(initials(&me.name)).font(TextStyle::new(20.0, 600.0)).color(p.text));
    vec![card(
        p,
        "profile-you",
        Some("Siz"),
        None,
        vec![
            item(
                p,
                "profile-photo",
                None,
                "Fotoğraf",
                Some("Bu sunucudaki diğer kişilere adınızın yanında görünür.".into()),
                vec![photo],
            ),
            item(
                p,
                "profile-name",
                None,
                "Adınız ve soyadınız",
                Some("Sol altta görünür, botlar da bilir.".into()),
                vec![value(p, me.name.clone())],
            ),
            item(p, "profile-role", None, "Rol", None, vec![value(p, role)]),
            item(p, "profile-bots", None, "Botlarınız", None, vec![value(p, format!("{mine} bot"))]),
        ],
    )]
}

fn general(s: &Host, p: &Pal) -> Vec<El> {
    use crate::prefs::{ChatWidth, Density, SendKey, ZOOMS};
    const THEMES: [&str; 3] = ["Sistemi izle", "Açık", "Koyu"];
    const WIDTHS: [&str; 3] = ["Okuma genişliği", "Geniş", "Bütün pencere"];
    const DENSITIES: [&str; 2] = ["Son mesajla", "Sıkışık"];
    const SEND_KEYS: [&str; 2] = ["Enter ile", "⌘ / Ctrl + Enter ile"];
    let theme = if s.follow_system {
        0
    } else if s.dark {
        2
    } else {
        1
    };
    let prefs = s.prefs;
    let zooms: Vec<String> = ZOOMS.iter().map(|z| format!("%{}", (z * 100.0).round())).collect();
    let zoom = ZOOMS.iter().position(|z| (z - prefs.zoom).abs() < 0.001).unwrap_or(3);
    let theme = choose(s, p, "theme", "Tema", &THEMES, THEMES[theme], |s, chosen| match chosen {
        "Sistemi izle" => s.follow_system_theme(),
        "Açık" => s.set_theme(false),
        _ => s.set_theme(true),
    });
    let width = choose(s, p, "chat-width", "Sohbet genişliği", &WIDTHS, WIDTHS[prefs.width as usize], |s, chosen| {
        s.prefs.width = match chosen {
            "Geniş" => ChatWidth::Wide,
            "Bütün pencere" => ChatWidth::Full,
            _ => ChatWidth::Normal,
        };
        s.save_prefs();
    });
    let density =
        choose(s, p, "density", "Kenar çubuğu", &DENSITIES, DENSITIES[prefs.density as usize], |s, chosen| {
            s.prefs.density = if chosen == "Sıkışık" { Density::Compact } else { Density::Comfortable };
            s.save_prefs();
        });
    let zoom = choose(s, p, "zoom", "Arayüz boyutu", &zooms, &zooms[zoom], |s, chosen| {
        let percent = chosen.trim_start_matches('%').parse::<f32>().unwrap_or(100.0);
        s.prefs.zoom = ZOOMS.iter().copied().find(|z| (z * 100.0).round() == percent).unwrap_or(1.0);
        s.save_prefs();
    });
    let send = choose(s, p, "send-key", "Mesajı gönder", &SEND_KEYS, SEND_KEYS[prefs.send as usize], |s, chosen| {
        s.prefs.send = if chosen == SEND_KEYS[1] { SendKey::Mod } else { SendKey::Enter };
        s.save_prefs();
    });
    // The first choice follows the computer; the others are each language in its own name, so a person who cannot read
    // the language now shown still finds theirs.
    let mut languages: Vec<&str> = vec![t!("settings_language_system")];
    languages.extend(crate::text::languages().iter().map(|l| l.label()));
    let shown = match prefs.language {
        None => languages[0],
        Some(_) => crate::text::current().label(),
    };
    let language = choose(s, p, "language", t!("settings_language"), &languages, shown, |s, chosen| {
        let picked = crate::text::languages().iter().find(|l| l.label() == chosen).map(|l| l.id());
        s.set_language(picked);
    });
    const TURNS: [&str; 2] = ["Yalnızca cevap", "Her şeyi göster"];
    let turns = choose(s, p, "turns", "Bot çalışırken", &TURNS, TURNS[prefs.all as usize], |s, chosen| {
        s.prefs.all = chosen == TURNS[1];
        s.save_prefs();
        s.rebuild();
    });
    vec![
        card(
            p,
            "general-look",
            Some("Görünüm"),
            None,
            vec![
                item(p, "language", None, t!("settings_language"), Some(t!("settings_language_hint").into()), vec![language]),
                item(p, "theme", None, "Tema", None, vec![theme]),
                item(
                    p,
                    "chat-width",
                    None,
                    "Sohbet genişliği",
                    Some("Geniş görünüm uzun tabloları ve kodu satır kırmadan gösterir. Bu cihazda.".into()),
                    vec![width],
                ),
                item(
                    p,
                    "density",
                    None,
                    "Kenar çubuğu",
                    Some(
                        "Sıkışık görünüm daha çok bot gösterir: her biri son mesajsız tek kısa satır. Bu cihazda."
                            .into(),
                    ),
                    vec![density],
                ),
                item(
                    p,
                    "zoom",
                    None,
                    "Arayüz boyutu",
                    Some("Bu cihazda tüm uygulamayı büyütür ya da küçültür.".into()),
                    vec![zoom],
                ),
                item(
                    p,
                    "turns",
                    None,
                    "Botun çalışması",
                    Some(
                        "Her cevabın altındaki Tüm konuşma, komutları, düşünceyi ve aradaki sözleri açar. Burada hepsi her zaman açık olur. Bu cihazda."
                            .into(),
                    ),
                    vec![turns],
                ),
            ],
        ),
        card(
            p,
            "general-typing",
            Some("Yazma"),
            None,
            vec![item(
                p,
                "send-key",
                None,
                "Mesajı gönder",
                Some("Diğeri satırı kırar. Bu cihazda saklanır.".into()),
                vec![send],
            )],
        ),
    ]
}

/// A list of choices in a field, open while `key` is the open one; picking one closes it and runs `pick`.
fn choose<O: AsRef<str>>(
    s: &Host,
    p: &Pal,
    key: &'static str,
    label: &str,
    options: &[O],
    current: &str,
    pick: impl Fn(&mut Host, &str) + Clone + 'static,
) -> El {
    let select = Select::new(key, options)
        .label(label)
        .current(Some(current))
        .appearance(SelectAppearance::Field)
        .width(220.0)
        .menu_width(220.0)
        .open(s.settings.select_open == Some(key))
        .on_toggle(move |s: &mut Host| {
            s.settings.select_open = if s.settings.select_open == Some(key) { None } else { Some(key) }
        })
        .on_close(|s: &mut Host| s.settings.select_open = None)
        .on_choose(move |s: &mut Host, chosen: &str, _: &mut Tx| {
            s.settings.select_open = None;
            pick(s, chosen);
        });
    let mut trigger = el();
    ui::mount(p, |k, layer| trigger = select.build(k, layer));
    trigger
}

/// The model providers codezal bots use: those with a key, then those that can be given one.
fn providers(s: &Host, p: &Pal) -> Vec<El> {
    let Some(list) = &s.settings.providers else { return vec![panels::faint(p, "Okunuyor…")] };
    let (on, off): (Vec<&protocol::Provider>, Vec<&protocol::Provider>) = list.iter().partition(|x| x.set);
    let mut rows: Vec<El> = on.iter().map(|x| provider(s, p, x)).collect();
    if rows.is_empty() {
        rows.push(empty(p, "providers-none", "Henüz bağlı sağlayıcı yok."));
    }
    let mut out = vec![card(
        p,
        "providers-on",
        Some("Bağlı"),
        Some(
            "Codezal ile çalışan botlar modeli buradan bağlanan sağlayıcının anahtarıyla kullanır. Anahtar sunucuda \
             mühürlü saklanır."
                .into(),
        ),
        rows,
    )];
    if !off.is_empty() {
        out.push(card(
            p,
            "providers-off",
            Some("Bağlanabilecekler"),
            None,
            off.iter().map(|x| provider(s, p, x)).collect(),
        ));
    }
    out
}

/// One provider's row, and under it its key form while that is being written.
fn provider(s: &Host, p: &Pal, pr: &protocol::Provider) -> El {
    let f = &s.settings;
    let letter = pr.name.chars().next().map(|c| c.to_uppercase().to_string()).unwrap_or_default();
    let mark = el()
        .key("mark")
        .w(36.0)
        .h(36.0)
        .radius(10.0)
        .fill(p.layer3)
        .center()
        .child(text(letter).font(TextStyle::new(15.0, 600.0)).color(p.text));
    let detail = match (pr.set, &pr.base_url) {
        (true, Some(url)) => format!("Bağlı · {url}"),
        (true, None) => "Bağlı · anahtar kaydedildi".into(),
        _ => "Bağlı değil".into(),
    };
    let set = pr.id.clone();
    let mut controls = vec![
        button(
            p,
            &format!("provider-set-{}", pr.id),
            if pr.set { "Değiştir" } else { "Anahtar ekle" },
            Variant::Neutral,
            None,
            true,
        )
        .on_press(move |s: &mut Host| {
            s.settings.provider = Some(set.clone());
            s.settings.key = TextEdit::new("").secure();
            s.settings.base_url = TextEdit::new("");
        }),
    ];
    if pr.set {
        let (id, name) = (pr.id.clone(), pr.name.clone());
        controls.push(
            button(p, &format!("provider-del-{}", pr.id), "Kaldır", Variant::GhostMuted, None, true).on_press(
                move |s: &mut Host| {
                    s.asking = Some(Ask::Yes {
                        title: "Sağlayıcıyı kaldır".into(),
                        words: format!(
                            "{name} kaldırılsın mı? Onu kullanan botlar başka bir sağlayıcıya geçene kadar çalışmaz."
                        ),
                        yes: "Kaldır",
                        then: YesFor::DeleteProvider(id.clone()),
                    });
                },
            ),
        );
    }
    let head = item(p, &format!("provider-{}", pr.id), Some(mark), pr.name.clone(), Some(detail), controls);
    if f.provider.as_deref() != Some(pr.id.as_str()) {
        return head;
    }
    let mut form = col().key("provider-form").w_full().px(16.0).pb(16.0).gap(8.0);
    if pr.id == "custom" {
        form = form.child(panels::field(p, "provider-url", "Adres (OpenAI uyumlu, …/v1)", &f.base_url, false, |s| {
            &mut s.settings.base_url
        }));
    }
    form = form.child(panels::field(p, "provider-key", "API anahtarı", &f.key, false, |s| &mut s.settings.key)).child(
        row()
            .key("provider-actions")
            .w_full()
            .gap(8.0)
            .child(spacer())
            .child(
                button(p, "provider-cancel", "Vazgeç", Variant::Ghost, None, true)
                    .on_press(|s: &mut Host| s.settings.provider = None),
            )
            .child(
                button(p, "provider-save", "Kaydet", Variant::Submit, None, true)
                    .on_press(|s: &mut Host| s.save_provider()),
            ),
    );
    col().key(format!("provider-open-{}", pr.id)).w_full().child(head).child(form)
}

fn icon_press(p: &Pal, key: &str, what: &'static Icon, label: &str) -> El {
    el().key(key.to_owned())
        .role("button")
        .label(label.to_owned())
        .w(32.0)
        .h(32.0)
        .radius(16.0)
        .center()
        .hover(p.layer3)
        .child(icon(what, 16.0).color(p.muted))
}

/// The notes every bot reads about the person, then where each bot's own notes are.
fn memory(s: &Host, p: &Pal) -> Vec<El> {
    let f = &s.settings;
    let mut rows = Vec::new();
    let mut hint = "Sabitlenen notlar her konuşmada bota mutlaka verilir.".to_owned();
    match &f.notes {
        None => rows.push(empty(p, "notes-wait", "Okunuyor…")),
        Some(n) => {
            hint = format!(
                "Sabitlenen notlar her konuşmada bota mutlaka verilir ({} / {} bayt dolu); diğerlerini bot ararken \
                 bulur.",
                n.essential_bytes, n.essential_budget
            );
            for note in &n.notes {
                let (id, id2, pinned) = (note.id.clone(), note.id.clone(), note.essential);
                let by = if note.origin == "bot" { "Bot yazdı" } else { "Siz yazdınız" };
                let pin_label = if pinned { "Sabitlemeyi kaldır" } else { "Sabitle" };
                let mut pin = icon_press(p, &format!("pin-{}", note.id), &shell::PIN, pin_label)
                    .on_press(move |s: &mut Host| s.note_essential(None, id.clone(), !pinned));
                if pinned {
                    pin = pin.fill(p.layer3);
                }
                rows.push(item(
                    p,
                    &format!("note-{}", note.id),
                    None,
                    note.text.clone(),
                    Some(by.into()),
                    vec![
                        pin,
                        icon_press(p, &format!("forget-{}", note.id), &shell::TRASH, "Sil")
                            .on_press(move |s: &mut Host| s.forget_note(None, id2.clone())),
                    ],
                ));
            }
            if n.notes.is_empty() {
                rows.push(empty(p, "notes-none", "Henüz kayıt yok."));
            }
        }
    }
    rows.push(
        row()
            .key("note-new")
            .w_full()
            .px(16.0)
            .py(12.0)
            .gap(8.0)
            .center_y()
            .child(inline_field(
                p,
                "note-field",
                "Kendiniz hakkında botların bilmesi gereken bir şey ekleyin",
                &f.note,
                |s| &mut s.settings.note,
                |s| s.add_note(None),
            ))
            .child(
                button(p, "note-add", "Ekle", Variant::Neutral, None, true).on_press(|s: &mut Host| s.add_note(None)),
            ),
    );
    let mut out = vec![card(p, "notes-you", Some("Sizin hakkınızda"), Some(hint), rows)];
    let bots: Vec<&protocol::Bot> = s.store.bots().iter().filter(|b| b.archived != Some(true)).collect();
    if !bots.is_empty() {
        let rows = bots
            .into_iter()
            .map(|b| {
                let id = b.id.clone();
                item(
                    p,
                    &format!("bot-notes-{}", b.id),
                    Some(el().key("face").w(28.0).h(28.0).child(shell::avatar(b, 28.0))),
                    b.name.clone(),
                    None,
                    vec![icon(&shell::CHEVRON_RIGHT, 16.0).color(p.muted)],
                )
                .role("button")
                .label(format!("{} botunun notları", b.name))
                .hover(p.layer2)
                .on_press(move |s: &mut Host| s.open_bot(&id))
            })
            .collect();
        out.push(card(
            p,
            "notes-bots",
            Some("Botların kendi notları"),
            Some("Her botun kendi tuttuğu notlar, botun sayfasındaki Hafıza bölümündedir.".into()),
            rows,
        ));
    }
    out
}

/// Every routine of the person's bots: its bot, its schedule and its switch; the row opens it.
fn routines(s: &Host, p: &Pal) -> Vec<El> {
    // An archived bot's routines do not run (the server skips them) and come back with it.
    let archived = |r: &&protocol::Routine| s.store.bots().iter().any(|b| b.id == r.bot && b.archived == Some(true));
    let mut list: Vec<&protocol::Routine> = s.store.routines().iter().filter(|r| !archived(r)).collect();
    list.sort_by_key(|r| (!r.enabled, r.next_run_at.unwrap_or(i64::MAX)));
    if list.is_empty() {
        return vec![card(
            p,
            "routines",
            None,
            None,
            vec![empty(p, "routines-none", "Rutin yok. Bir botun sağ panelinden ekleyebilirsiniz.")],
        )];
    }
    let rows = list
        .into_iter()
        .map(|r| {
            let bot = s.store.bots().iter().find(|b| b.id == r.bot);
            let who = bot.map_or("?", |b| b.name.as_str());
            let (toggle, page, bot_id) = (r.id.clone(), r.id.clone(), r.bot.clone());
            let mut face = el().key("routine-face").w(28.0).h(28.0);
            if let Some(b) = bot {
                face = face.child(shell::avatar(b, 28.0));
            }
            item(
                p,
                &format!("routine-{}", r.id),
                Some(face),
                r.name.clone(),
                Some(format!("{who} · {}", panels::schedule_words(&r.schedule))),
                vec![
                    shell::switch(p, &format!("routine-on-{}", r.id), r.enabled)
                        .on_press(move |s: &mut Host| s.routine(toggle.clone(), "toggle")),
                ],
            )
            .role("button")
            .label(format!("{} rutinini aç", r.name))
            .hover(p.layer2)
            .on_press(move |s: &mut Host| s.open_routine(Some(&page), &bot_id))
        })
        .collect();
    vec![card(p, "routines", None, None, rows)]
}

/// The person's folders, a new one, and the bots they archived.
fn groups(s: &Host, p: &Pal) -> Vec<El> {
    let me = s.me.as_ref().map(|m| m.id.as_str());
    let mine = |b: &&protocol::Bot| b.owner.as_deref().is_none_or(|o| Some(o) == me);
    let mut rows = vec![
        row()
            .key("group-new")
            .w_full()
            .px(16.0)
            .py(12.0)
            .gap(8.0)
            .center_y()
            .child(inline_field(
                p,
                "group-name",
                "Yeni klasör adı",
                &s.settings.group_name,
                |s| &mut s.settings.group_name,
                |s| s.add_group(),
            ))
            .child(
                button(p, "group-add", "Klasör ekle", Variant::Neutral, None, true)
                    .on_press(|s: &mut Host| s.add_group()),
            ),
    ];
    for g in s.store.groups() {
        let n = s
            .store
            .bots()
            .iter()
            .filter(|b| b.archived != Some(true) && b.group.as_deref() == Some(g.id.as_str()))
            .count();
        let (id, name) = (g.id.clone(), g.name.clone());
        rows.push(item(
            p,
            &format!("group-{}", g.id),
            Some(icon(&shell::FOLDER, 16.0).color(p.muted)),
            g.name.clone(),
            Some(format!("{n} bot")),
            vec![button(p, &format!("group-del-{}", g.id), "Sil", Variant::GhostMuted, None, true).on_press(
                move |s: &mut Host| {
                    s.asking = Some(Ask::Yes {
                        title: "Klasörü sil".into(),
                        words: format!("\"{name}\" klasörü silinsin mi? İçindeki botlar Özel’e döner."),
                        yes: "Sil",
                        then: YesFor::DeleteGroup(id.clone()),
                    });
                },
            )],
        ));
    }
    if s.store.groups().is_empty() {
        rows.push(empty(p, "groups-none", "Klasörün yok."));
    }
    // An archived bot is out of the list but keeps everything; here it comes back.
    let archived: Vec<&protocol::Bot> =
        s.store.bots().iter().filter(|b| b.archived == Some(true)).filter(mine).collect();
    let mut gone = Vec::new();
    for b in &archived {
        let id = b.id.clone();
        gone.push(item(
            p,
            &format!("archived-{}", b.id),
            Some(el().key("face").w(28.0).h(28.0).child(shell::avatar(b, 28.0))),
            b.name.clone(),
            None,
            vec![
                button(p, &format!("restore-{}", b.id), "Geri getir", Variant::Neutral, None, true)
                    .on_press(move |s: &mut Host| s.restore_bot(id.clone())),
            ],
        ));
    }
    if gone.is_empty() {
        gone.push(empty(p, "archived-none", "Arşivlenen bot yok. Kenar çubuğundan arşivlenen bot burada bekler."));
    }
    vec![
        card(
            p,
            "groups",
            Some("Klasörlerin"),
            Some("Klasörler bot listeni bölümlere ayırır. Bir klasör silinince içindeki botlar Özel’e döner.".into()),
            rows,
        ),
        card(p, "archived", Some("Arşivlenen botlar"), None, gone),
    ]
}

/// Everyone on the server, with their role.
fn people(s: &Host, p: &Pal) -> Vec<El> {
    let me = s.me.as_ref().map(|m| m.id.as_str());
    let rows = s
        .people
        .iter()
        .map(|x| {
            let tile = el()
                .key("person-tile")
                .w(36.0)
                .h(36.0)
                .radius(10.0)
                .fill(p.layer3)
                .center()
                .child(text(initials(&x.name)).font(TextStyle::new(13.0, 600.0)).color(p.text));
            let mut controls = Vec::new();
            if Some(x.id.as_str()) == me {
                controls.push(tag(p, "you", "siz"));
            }
            item(p, &format!("person-{}", x.id), Some(tile), x.name.clone(), Some(role_words(&x.role).into()), controls)
        })
        .collect();
    vec![
        card(p, "people", None, Some("Bu sunucuyu kullanan kişiler. Herkesin sohbetleri kendine aittir.".into()), rows),
        panels::faint(
            p,
            "Yeni kişileri openrustbot.com hesabınızdan davet edersiniz; sunucu bağlıyken listeye kendiliğinden gelirler.",
        ),
    ]
}

/// The servers this app can open, with this computer's first; the open one is marked and the others open with a
/// press. Under them, the form that adds one.
fn server_list(s: &Host, p: &Pal) -> El {
    use crate::servers::Open;
    let f = &s.settings;
    let lead = |what: &'static Icon| {
        el().key("mark").w(36.0).h(36.0).radius(10.0).fill(p.layer3).center().child(icon(what, 18.0).color(p.text))
    };
    let control = |which: Open, key: String| {
        if which == s.open {
            tag(p, &key, "Açık")
        } else if s.switching {
            value(p, "")
        } else {
            button(p, &key, "Aç", Variant::Neutral, None, true).on_press(move |s: &mut Host| s.open_server(which.clone()))
        }
    };
    let mut rows = vec![item(
        p,
        "server-here",
        Some(lead(&shell::MONITOR)),
        "Bu bilgisayar",
        Some("Bu bilgisayarda çalışır; anahtar ve internet gerekmez.".into()),
        vec![control(Open::Here, "server-open-here".into())],
    )];
    if s.open == Open::Given {
        rows.push(item(
            p,
            "server-given",
            Some(lead(&shell::SERVER)),
            crate::servers::name_of(&s.endpoint.base),
            Some("Açılışta OPENRUSTBOT_URL ile verildi; listede tutulmaz.".into()),
            vec![tag(p, "server-open-given", "Açık")],
        ));
    }
    for r in &s.servers.remotes {
        let which = Open::Remote(r.id.clone());
        let mut controls = vec![control(which.clone(), format!("server-open-{}", r.id))];
        if which != s.open {
            let (id, name) = (r.id.clone(), r.name.clone());
            controls.push(
                button(p, &format!("server-forget-{}", r.id), "Kaldır", Variant::GhostMuted, None, true).on_press(
                    move |s: &mut Host| {
                        s.asking = Some(Ask::Yes {
                            title: "Sunucuyu kaldır".into(),
                            words: format!(
                                "{name} bu bilgisayarın listesinden ve anahtarıyla birlikte çıkarılsın mı? Sunucunun \
                                 kendisi ve oradaki botlar değişmez; eşleştirmeyle eklendiyse oturumu sunucunun \
                                 Bağlantı sayfasından kapatabilirsiniz."
                            ),
                            yes: "Kaldır",
                            then: YesFor::ForgetServer(id.clone()),
                        });
                    },
                ),
            );
        }
        rows.push(item(p, &format!("server-{}", r.id), Some(lead(&shell::SERVER)), r.name.clone(), Some(r.base.clone()), controls));
    }
    if f.server_form {
        let busy = f.server_busy;
        rows.push(
            col()
                .key("server-form")
                .w_full()
                .px(16.0)
                .pb(16.0)
                .pt(8.0)
                .gap(8.0)
                .child(panels::field(p, "server-address", "Adres ya da eşleştirme bağlantısı", &f.server_address, false, |s| {
                    &mut s.settings.server_address
                }))
                .child(panels::field(p, "server-key", "Erişim anahtarı (eşleştirme bağlantısıyla gerekmez)", &f.server_key, false, |s| {
                    &mut s.settings.server_key
                }))
                .child(
                    row()
                        .key("server-actions")
                        .w_full()
                        .gap(8.0)
                        .center_y()
                        .children(busy.then(|| panels::faint(p, "Sunucuya soruluyor…")))
                        .child(spacer())
                        .child(
                            button(p, "server-cancel", "Vazgeç", Variant::Ghost, None, !busy)
                                .on_press(|s: &mut Host| s.settings.server_form = false),
                        )
                        .child(
                            button(p, "server-add", "Ekle", Variant::Submit, None, !busy)
                                .on_press(|s: &mut Host| s.add_server()),
                        ),
                ),
        );
    } else {
        rows.push(
            row().key("server-more").w_full().px(16.0).py(12.0).child(
                button(p, "server-new", "Sunucu ekle", Variant::Neutral, None, true)
                    .on_press(|s: &mut Host| s.open_server_form()),
            ),
        );
    }
    card(
        p,
        "servers",
        Some("Sunucular"),
        Some(
            "Pencere bir seferde bir sunucuyu gösterir. Başka bir sunucu, adresi ve erişim anahtarıyla ya da o sunucunun \
             bu sayfada gösterdiği eşleştirme bağlantısıyla eklenir. Bu bilgisayarın sunucusu, başka birine geçince de \
             çalışmaya devam eder."
                .into(),
        ),
        rows,
    )
}

/// The servers this app can open, the one open now, pairing another device and the devices signed in.
fn connection(s: &Host, p: &Pal) -> Vec<El> {
    let f = &s.settings;
    let servers = server_list(s, p);
    let server = card(
        p,
        "server",
        Some("Açık sunucu"),
        None,
        vec![
            item(p, "server-address", None, "Adres", None, vec![value(p, s.endpoint.base.clone())]),
            item(
                p,
                "server-state",
                None,
                "Durum",
                None,
                vec![value(p, if s.connected { "Bağlı" } else { "Bağlanıyor…" })],
            ),
        ],
    );
    let pair = match &f.pair {
        None => item(
            p,
            "pair",
            None,
            "QR kodu",
            Some("iPhone uygulamasıyla okutulur; 2 dakika geçerlidir.".into()),
            vec![
                button(p, "pair-show", "QR kodu göster", Variant::Neutral, None, true)
                    .on_press(|s: &mut Host| s.pair()),
            ],
        ),
        Some((link, width, dark)) => col()
            .key("pair-open")
            .w_full()
            .padding(16.0)
            .gap(10.0)
            .child(row().key("pair-qr").w_full().child(spacer()).child(panels::qr(*width, dark)).child(spacer()))
            .child(panels::faint(
                p,
                "Telefonun kamerasıyla ya da uygulamadaki \"QR ile eşle\" ile okutun. Okutulamazsa bu bağlantıyı \
                 telefonda açın:",
            ))
            .child(text(link.clone()).font(type_::LABEL).color(p.muted).wrap_anywhere())
            .child(row().key("pair-again").w_full().child(spacer()).child(
                button(p, "pair-new", "Yeni kod", Variant::Ghost, None, true).on_press(|s: &mut Host| s.pair()),
            )),
    };
    let pair = card(
        p,
        "pair",
        Some("Başka bir cihaz bağla"),
        Some("Telefon uygulamasında bu sunucuya oturum açmak için.".into()),
        vec![pair],
    );
    let now = crate::now_ms();
    let devices = match &f.sessions {
        None => vec![empty(p, "sessions-wait", "Okunuyor…")],
        Some(list) if list.is_empty() => vec![empty(p, "sessions-none", "Eşlenmiş cihaz yok.")],
        Some(list) => list
            .iter()
            .map(|x| {
                let id = x.id.clone();
                let control = if x.current {
                    tag(p, "this", "Bu cihaz")
                } else {
                    button(p, &format!("session-end-{}", x.id), "Oturumu kapat", Variant::GhostMuted, None, true)
                        .on_press(move |s: &mut Host| s.end_session(id.clone()))
                };
                item(
                    p,
                    &format!("session-{}", x.id),
                    None,
                    x.device.clone(),
                    Some(format!("Son kullanım {}", shell::short_time(x.last_seen_at, now))),
                    vec![control],
                )
            })
            .collect(),
    };
    vec![servers, server, pair, card(p, "sessions", Some("Oturum açık cihazlar"), None, devices)]
}

fn about(_s: &Host, p: &Pal) -> Vec<El> {
    let logo = protocol::Bot {
        avatar: Some("object:sprout".into()),
        color: Some(shell::COLORS[0].into()),
        ..Default::default()
    };
    vec![
        row().key("about-head").w_full().gap(16.0).center_y().child(shell::avatar(&logo, 56.0)).child(
            col()
                .key("about-words")
                .gap(2.0)
                .child(text("openrustbot").font(TextStyle::new(20.0, 600.0)).color(p.text))
                .child(text(format!("Sürüm {}", env!("CARGO_PKG_VERSION"))).color(p.muted)),
        ),
        card(
            p,
            "license",
            Some("Lisans"),
            None,
            vec![
                item(
                    p,
                    "license-own",
                    None,
                    "openrustbot",
                    Some(
                        "PolyForm Noncommercial 1.0.0 lisansıyla dağıtılır; ticari olmayan her kullanım serbesttir."
                            .into(),
                    ),
                    vec![],
                ),
                item(
                    p,
                    "license-others",
                    None,
                    "Üçüncü taraf bildirimleri",
                    Some(
                        "Simgeler Lucide'dan (ISC ve MIT), bot yüzleri open-bot-avatar'dan (MIT); lisans metinleri \
                         depodaki THIRD_PARTY_NOTICES.md dosyasında."
                            .into(),
                    ),
                    vec![],
                ),
            ],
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
        self.follow_system = false;
        self.save_theme(if dark { "dark" } else { "light" });
    }

    /// The look follows the computer's own light or dark setting from now on.
    fn follow_system_theme(&mut self) {
        self.follow_system = true;
        self.save_theme("system");
    }

    /// Keeps this computer's choices for the next run; a failed save says the choice lasts until then.
    /// Shows the app in `picked` (a language's id), or in the computer's language for `None`, and asks the server's
    /// texts in it from now on. What was read in the last language (the catalog's words) is read again.
    pub(crate) fn set_language(&mut self, picked: Option<&'static str>) {
        self.prefs.language = picked;
        let id = crate::text::choose(picked);
        self.api = self.api.clone().with_language(id);
        self.discover.catalog = None;
        self.save_prefs();
        self.rebuild();
    }

    pub(crate) fn save_prefs(&mut self) {
        if let Err(e) = self.prefs.save() {
            self.said = Some(format!("Ayar kaydedilemedi, bir sonraki açılışta eskisine döner: {e}"));
        }
    }

    fn save_theme(&mut self, theme: &str) {
        let file = theme_file();
        let saved = file.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|_| std::fs::write(&file, theme));
        if let Err(e) = saved {
            self.said = Some(format!("Görünüm kaydedilemedi, bir sonraki açılışta eskisine döner: {e}"));
        }
    }

    pub(crate) fn open_tab(&mut self, tab: Tab) {
        self.settings.tab = tab;
        self.said = None;
        match tab {
            Tab::Usage => self.load_usage(),
            Tab::Connections => self.load_connections(),
            Tab::Vault => self.load_vault(),
            Tab::Notices => self.load_push(),
            _ => {}
        }
    }

    fn add_group(&mut self) {
        let name = self.settings.group_name.text.trim().to_owned();
        if name.is_empty() {
            self.said = Some("Klasörün bir adı olmalı.".into());
            return;
        }
        self.settings.group_name = TextEdit::new("");
        let api = self.api.clone();
        self.job(async move {
            api.new_group(&name).await?;
            Ok(panels::Loaded::Said(format!("\"{name}\" klasörü eklendi.")))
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

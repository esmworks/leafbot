//! Settings › Bağlantılar and Settings › Kasa: the person's remote MCP servers (Gmail among them) and the API keys
//! their bots use. Secrets are typed here once and go to the server; nothing shows them again.

use crate::panels::{self, Loaded};
use crate::settings::{card, empty, item, tag};
use crate::ui::{Ask, YesFor};
use crate::Host;
use protocol::{ConnectionAuth, ConnectionStatus, KeyPlacement};
use rune::tok::type_;
use rune::{El, TextEdit, col, row, spacer, text};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

/// What is being added: Gmail, or a server by its address.
#[derive(Clone, Copy, PartialEq, Eq, Default)]
pub enum Adding {
    #[default]
    Nothing,
    Gmail,
    Address,
}

/// The two sections' state.
#[derive(Default)]
pub struct Connect {
    pub list: Option<protocol::Connections>,
    pub adding: Adding,
    pub auth: ConnectionAuth,
    pub url: TextEdit,
    pub name: TextEdit,
    pub token: TextEdit,
    pub client_id: TextEdit,
    pub client_secret: TextEdit,
    /// The connection whose tools are shown.
    pub open: Option<String>,
    pub keys: Option<protocol::VaultKeys>,
    pub key_form: bool,
    pub key_name: TextEdit,
    pub key_origin: TextEdit,
    pub key_placement: KeyPlacement,
    pub key_param: TextEdit,
    pub key_secret: TextEdit,
    pub key_note: TextEdit,
}

fn status_words(c: &protocol::Connection) -> String {
    let state = match c.status {
        ConnectionStatus::Connected => format!("Bağlı · {} araç", c.tools.iter().filter(|t| t.enabled).count()),
        ConnectionStatus::Error => "Hata".into(),
        _ => "Giriş bekliyor".into(),
    };
    match &c.error {
        Some(e) if c.status != ConnectionStatus::Connected => format!("{state} · {e}"),
        _ => state,
    }
}

pub fn connections(s: &Host, p: &Pal) -> Vec<El> {
    let f = &s.settings.connect;
    let Some(list) = &f.list else { return vec![panels::faint(p, "Okunuyor…")] };
    let mut rows: Vec<El> = Vec::new();
    for c in &list.connections {
        rows.push(connection(s, p, c));
    }
    if rows.is_empty() {
        rows.push(empty(p, "conn-none", "Henüz bağlantı yok."));
    }
    let mut out = vec![card(
        p,
        "conn-list",
        Some("Bağlantılar"),
        Some(
            "Botların kullanabildiği uzak MCP sunucuları. Jeton ve girişler sunucuda mühürlü durur; bot onları hiç görmez, \
             araçlara sunucu üzerinden ulaşır. Bağlantı yalnız senin sohbetlerinde görünür."
                .into(),
        ),
        rows,
    )];
    let add = |key: &str, label: &str, what: Adding| {
        button(p, key, label, Variant::Neutral, None, true).on_press(move |s: &mut Host| {
            let f = &mut s.settings.connect;
            f.adding = what;
            f.auth = if what == Adding::Gmail { ConnectionAuth::Oauth } else { ConnectionAuth::None };
            for t in [&mut f.url, &mut f.name, &mut f.client_id] {
                *t = TextEdit::new("");
            }
            f.token = TextEdit::new("").secure();
            f.client_secret = TextEdit::new("").secure();
        })
    };
    let form = match f.adding {
        Adding::Nothing => item(
            p,
            "conn-add",
            None,
            "Yeni bağlantı",
            Some("Gmail ya da adresini bildiğin bir MCP sunucusu.".into()),
            vec![add("conn-add-gmail", "Gmail", Adding::Gmail), add("conn-add-url", "Adresle ekle", Adding::Address)],
        ),
        Adding::Gmail => gmail_form(p, f, &list.redirect_url),
        Adding::Address => address_form(p, f),
    };
    out.push(card(p, "conn-new", None, None, vec![form]));
    out
}

fn connection(s: &Host, p: &Pal, c: &protocol::Connection) -> El {
    let open = s.settings.connect.open.as_deref() == Some(c.id.as_str());
    let mut controls = Vec::new();
    if c.auth == ConnectionAuth::Oauth && c.status != ConnectionStatus::Connected {
        let id = c.id.clone();
        controls.push(button(p, &format!("conn-signin-{}", c.id), "Giriş yap", Variant::Submit, None, true).on_press(move |s: &mut Host| s.connection_sign_in(id.clone())));
    }
    let id = c.id.clone();
    controls.push(
        button(p, &format!("conn-tools-{}", c.id), if open { "Kapat" } else { "Araçlar" }, Variant::Ghost, None, true).on_press(move |s: &mut Host| {
            let f = &mut s.settings.connect;
            f.open = if f.open.as_deref() == Some(id.as_str()) { None } else { Some(id.clone()) };
        }),
    );
    let (id, name) = (c.id.clone(), c.name.clone());
    controls.push(button(p, &format!("conn-del-{}", c.id), "Kaldır", Variant::GhostMuted, None, true).on_press(move |s: &mut Host| {
        s.asking = Some(Ask::Yes {
            title: "Bağlantıyı kaldır".into(),
            words: format!("{name} kaldırılsın mı? Botlar araçlarını kullanamaz; giriş varsa servisten de geri alınır."),
            yes: "Kaldır",
            then: YesFor::DeleteConnection(id.clone()),
        });
    }));
    controls.insert(0, tag(p, "slug", &c.slug));
    let head = item(p, &format!("conn-{}", c.id), None, c.name.clone(), Some(status_words(c)), controls);
    if !open {
        return head;
    }
    let mut tools = col().key("conn-tools").w_full().px(16.0).pb(12.0).gap(4.0);
    if c.tools.is_empty() {
        tools = tools.child(text("Araç listesi yok. Bağlandıktan sonra Yenile.").font(type_::LABEL).color(p.muted));
    }
    for t in &c.tools {
        let (cid, tname, on) = (c.id.clone(), t.name.clone(), t.enabled);
        let mut words = t.description.clone().unwrap_or_default();
        if t.here {
            words = format!("Bu sunucuda çalışır, göndermeden önce sorar. {words}");
        }
        tools = tools.child(item(
            p,
            &format!("tool-{}", t.name),
            None,
            t.title.clone().unwrap_or_else(|| t.name.clone()),
            Some(words.chars().take(160).collect()),
            vec![button(p, &format!("tool-switch-{}", t.name), if on { "Açık" } else { "Kapalı" }, if on { Variant::Neutral } else { Variant::GhostMuted }, None, true)
                .on_press(move |s: &mut Host| s.switch_tool(cid.clone(), tname.clone(), !on))],
        ));
    }
    let cid = c.id.clone();
    tools = tools.child(
        row().key("conn-tools-actions").w_full().child(spacer()).child(
            button(p, "conn-refresh", "Yenile", Variant::Ghost, None, true).on_press(move |s: &mut Host| s.refresh_connection(cid.clone())),
        ),
    );
    col().key(format!("conn-open-{}", c.id)).w_full().child(head).child(tools)
}

fn actions(p: &Pal, key: &str, save: &str, then: fn(&mut Host), cancel: fn(&mut Host)) -> El {
    row()
        .key(key.to_owned())
        .w_full()
        .gap(8.0)
        .child(spacer())
        .child(button(p, &format!("{key}-cancel"), "Vazgeç", Variant::Ghost, None, true).on_press(cancel))
        .child(button(p, &format!("{key}-save"), save, Variant::Submit, None, true).on_press(then))
}

fn gmail_form(p: &Pal, f: &Connect, redirect: &str) -> El {
    col()
        .key("conn-gmail")
        .w_full()
        .px(16.0).py(16.0)
        .gap(8.0)
        .child(
            text(format!(
                "Gmail için kendi Google Cloud uygulaman gerekir: console.cloud.google.com › API'ler ve Hizmetler › Kimlik bilgileri'nde \
                 Gmail API'yi aç, bir OAuth istemcisi oluştur ve yönlendirme adresi olarak şunu ekle: {redirect}"
            ))
            .font(type_::LABEL)
            .color(p.muted)
            .wrap(),
        )
        .child(panels::field(p, "conn-client-id", "İstemci kimliği (client ID)", &f.client_id, false, |s| &mut s.settings.connect.client_id))
        .child(panels::field(p, "conn-client-secret", "İstemci sırrı (client secret)", &f.client_secret, false, |s| &mut s.settings.connect.client_secret))
        .child(actions(p, "conn-gmail-actions", "Ekle ve giriş yap", Host::add_connection, |s| s.settings.connect.adding = Adding::Nothing))
}

fn address_form(p: &Pal, f: &Connect) -> El {
    let choice = |key: &str, label: &str, auth: ConnectionAuth| {
        let on = f.auth == auth;
        button(p, key, label, if on { Variant::Neutral } else { Variant::Ghost }, None, true).on_press(move |s: &mut Host| s.settings.connect.auth = auth)
    };
    let mut form = col()
        .key("conn-address")
        .w_full()
        .px(16.0).py(16.0)
        .gap(8.0)
        .child(panels::field(p, "conn-url", "Sunucunun adresi (Streamable HTTP)", &f.url, false, |s| &mut s.settings.connect.url))
        .child(panels::field(p, "conn-name", "Ad (isteğe bağlı)", &f.name, false, |s| &mut s.settings.connect.name))
        .child(
            row()
                .key("conn-auth")
                .gap(8.0)
                .child(choice("conn-auth-none", "Giriş yok", ConnectionAuth::None))
                .child(choice("conn-auth-token", "Jeton", ConnectionAuth::Token))
                .child(choice("conn-auth-oauth", "Tarayıcıda giriş", ConnectionAuth::Oauth)),
        );
    match f.auth {
        ConnectionAuth::Token => form = form.child(panels::field(p, "conn-token", "Jeton", &f.token, false, |s| &mut s.settings.connect.token)),
        ConnectionAuth::Oauth => {
            form = form.child(
                text("Sunucu izin verirse uygulama kendini kaydeder; vermezse kendi OAuth uygulamanın kimliğini gir.")
                    .font(type_::LABEL)
                    .color(p.muted)
                    .wrap(),
            );
            form = form
                .child(panels::field(p, "conn-client-id", "İstemci kimliği (isteğe bağlı)", &f.client_id, false, |s| &mut s.settings.connect.client_id))
                .child(panels::field(p, "conn-client-secret", "İstemci sırrı (isteğe bağlı)", &f.client_secret, false, |s| &mut s.settings.connect.client_secret));
        }
        _ => {}
    }
    form.child(actions(p, "conn-address-actions", "Ekle", Host::add_connection, |s| s.settings.connect.adding = Adding::Nothing))
}

pub fn vault(s: &Host, p: &Pal) -> Vec<El> {
    let f = &s.settings.connect;
    let Some(keys) = &f.keys else { return vec![panels::faint(p, "Okunuyor…")] };
    let mut rows: Vec<El> = keys
        .keys
        .iter()
        .map(|k| {
            let (id, name) = (k.id.clone(), k.name.clone());
            let place = match k.placement {
                KeyPlacement::Header => format!("başlık {}", k.param.clone().unwrap_or_default()),
                KeyPlacement::Query => format!("sorgu ?{}=", k.param.clone().unwrap_or_default()),
                _ => "Bearer".into(),
            };
            let mut hint = format!("{} · {place}", k.origin);
            if let Some(n) = &k.note {
                hint.push_str(&format!(" · {n}"));
            }
            item(
                p,
                &format!("key-{}", k.id),
                None,
                k.name.clone(),
                Some(hint),
                vec![button(p, &format!("key-del-{}", k.id), "Kaldır", Variant::GhostMuted, None, true).on_press(move |s: &mut Host| {
                    s.asking = Some(Ask::Yes {
                        title: "Anahtarı kaldır".into(),
                        words: format!("“{name}” kasadan silinsin mi? Onu kullanan botlar bir dahaki istekte yeniden sorar."),
                        yes: "Kaldır",
                        then: YesFor::DeleteVaultKey(id.clone()),
                    });
                })],
            )
        })
        .collect();
    if rows.is_empty() {
        rows.push(empty(p, "keys-none", "Kasada anahtar yok. Bir bot bir API'ye ihtiyaç duyduğunda sohbette ister."));
    }
    let mut out = vec![card(
        p,
        "keys",
        Some("API anahtarları"),
        Some(
            "Botlar anahtarı görmez: isteği sunucuya yaptırır, sunucu anahtarı yalnız onun adresine koyar ve cevaptan çıkarır. \
             Bir şeyi değiştirebilecek istekler (GET dışındakiler) önce sana sorulur."
                .into(),
        ),
        rows,
    )];
    let form = if f.key_form {
        let choice = |key: &str, label: &str, place: KeyPlacement| {
            let on = f.key_placement == place;
            button(p, key, label, if on { Variant::Neutral } else { Variant::Ghost }, None, true).on_press(move |s: &mut Host| s.settings.connect.key_placement = place)
        };
        let mut form = col()
            .key("key-form")
            .w_full()
            .px(16.0).py(16.0)
            .gap(8.0)
            .child(panels::field(p, "key-name", "Ad (botlar bununla çağırır, ör. github)", &f.key_name, false, |s| &mut s.settings.connect.key_name))
            .child(panels::field(p, "key-origin", "Adres (ör. https://api.github.com)", &f.key_origin, false, |s| &mut s.settings.connect.key_origin))
            .child(
                row()
                    .key("key-place")
                    .gap(8.0)
                    .child(choice("key-place-bearer", "Bearer", KeyPlacement::Bearer))
                    .child(choice("key-place-header", "Başlıkta", KeyPlacement::Header))
                    .child(choice("key-place-query", "Sorguda", KeyPlacement::Query)),
            );
        if f.key_placement != KeyPlacement::Bearer {
            form = form.child(panels::field(p, "key-param", "Başlığın ya da parametrenin adı", &f.key_param, false, |s| &mut s.settings.connect.key_param));
        }
        form.child(panels::field(p, "key-secret", "Anahtar", &f.key_secret, false, |s| &mut s.settings.connect.key_secret))
            .child(panels::field(p, "key-note", "Not (isteğe bağlı)", &f.key_note, false, |s| &mut s.settings.connect.key_note))
            .child(actions(p, "key-actions", "Kaydet", Host::add_vault_key, |s| s.settings.connect.key_form = false))
    } else {
        item(
            p,
            "key-add",
            None,
            "Yeni anahtar",
            None,
            vec![button(p, "key-add-open", "Anahtar ekle", Variant::Neutral, None, true).on_press(|s: &mut Host| {
                let f = &mut s.settings.connect;
                f.key_form = true;
                f.key_placement = KeyPlacement::Bearer;
                for t in [&mut f.key_name, &mut f.key_origin, &mut f.key_param, &mut f.key_note] {
                    *t = TextEdit::new("");
                }
                f.key_secret = TextEdit::new("").secure();
            })],
        )
    };
    out.push(card(p, "key-new", None, None, vec![form]));
    out
}

fn opt(t: &TextEdit) -> Option<String> {
    Some(t.text.trim().to_owned()).filter(|v| !v.is_empty())
}

impl Host {
    pub(crate) fn load_connections(&self) {
        let api = self.api.clone();
        self.job(async move { Ok(Loaded::Connections(api.connections().await?)) });
    }

    pub(crate) fn load_vault(&self) {
        let api = self.api.clone();
        self.job(async move { Ok(Loaded::Vault(api.vault_keys().await?)) });
    }

    fn add_connection(&mut self) {
        let f = &mut self.settings.connect;
        let new = match f.adding {
            Adding::Gmail => protocol::NewConnection {
                catalog: Some("gmail".into()),
                client_id: opt(&f.client_id),
                client_secret: opt(&f.client_secret),
                ..Default::default()
            },
            Adding::Address => protocol::NewConnection {
                url: opt(&f.url),
                name: opt(&f.name),
                auth: f.auth,
                token: opt(&f.token).filter(|_| f.auth == ConnectionAuth::Token),
                client_id: opt(&f.client_id).filter(|_| f.auth == ConnectionAuth::Oauth),
                client_secret: opt(&f.client_secret).filter(|_| f.auth == ConnectionAuth::Oauth),
                ..Default::default()
            },
            Adding::Nothing => return,
        };
        let api = self.api.clone();
        self.job(async move {
            let made = api.new_connection(&new).await?;
            // An OAuth connection goes straight on to its sign-in in the browser.
            if made.auth == ConnectionAuth::Oauth {
                let url = api.connection_sign_in(&made.id).await?.url;
                open_in_browser(&url)?;
            }
            Ok(Loaded::ConnectionAdded(api.connections().await?))
        });
    }

    fn connection_sign_in(&self, id: String) {
        let api = self.api.clone();
        self.job(async move {
            let url = api.connection_sign_in(&id).await?.url;
            open_in_browser(&url)?;
            Ok(Loaded::Said("Girişi tarayıcıda bitir, sonra Araçlar › Yenile.".into()))
        });
    }

    fn refresh_connection(&self, id: String) {
        let api = self.api.clone();
        self.job(async move {
            api.refresh_connection(&id).await?;
            Ok(Loaded::Connections(api.connections().await?))
        });
    }

    fn switch_tool(&self, id: String, tool: String, enabled: bool) {
        let api = self.api.clone();
        self.job(async move {
            let change = protocol::EditConnection { tools: vec![protocol::ToolSwitch { name: tool, enabled }], ..Default::default() };
            api.edit_connection(&id, &change).await?;
            Ok(Loaded::Connections(api.connections().await?))
        });
    }

    pub(crate) fn delete_connection(&self, id: String) {
        let api = self.api.clone();
        self.job(async move {
            api.delete_connection(&id).await?;
            Ok(Loaded::Connections(api.connections().await?))
        });
    }

    fn add_vault_key(&mut self) {
        let f = &mut self.settings.connect;
        let new = protocol::NewVaultKey {
            name: f.key_name.text.trim().to_owned(),
            origin: f.key_origin.text.trim().to_owned(),
            placement: f.key_placement,
            param: opt(&f.key_param).filter(|_| f.key_placement != KeyPlacement::Bearer),
            secret: f.key_secret.text.trim().to_owned(),
            note: opt(&f.key_note),
        };
        let api = self.api.clone();
        self.job(async move {
            api.new_vault_key(&new).await?;
            Ok(Loaded::VaultKeyAdded(api.vault_keys().await?))
        });
    }

    pub(crate) fn delete_vault_key(&self, id: String) {
        let api = self.api.clone();
        self.job(async move {
            api.delete_vault_key(&id).await?;
            Ok(Loaded::Vault(api.vault_keys().await?))
        });
    }
}

/// Opens an http(s) address in the person's browser.
fn open_in_browser(url: &str) -> anyhow::Result<()> {
    anyhow::ensure!(url.starts_with("https://") || url.starts_with("http://"), "the sign-in address is not a web address");
    std::process::Command::new("open").arg(url).spawn()?;
    Ok(())
}

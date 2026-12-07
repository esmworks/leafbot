//! Settings › Bağlantılar and Settings › Kasa: the person's remote MCP servers (Gmail among them) and the API keys
//! their bots use. Secrets are typed here once and go to the server; nothing shows them again.

use crate::panels::{self, Loaded};
use crate::settings::{card, empty, item, tag};
use crate::text::{plural, t};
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
    /// The website sign-ins beside the keys (`vault_logins`).
    pub logins: crate::vault_logins::Logins,
}

fn status_words(c: &protocol::Connection) -> String {
    let state = match c.status {
        ConnectionStatus::Connected => plural!("connect_status_connected", c.tools.iter().filter(|t| t.enabled).count()),
        ConnectionStatus::Error => t!("connect_status_error").into(),
        _ => t!("connect_status_waiting").into(),
    };
    match &c.error {
        Some(e) if c.status != ConnectionStatus::Connected => format!("{state} · {e}"),
        _ => state,
    }
}

pub fn connections(s: &Host, p: &Pal) -> Vec<El> {
    let f = &s.settings.connect;
    let Some(list) = &f.list else { return vec![panels::faint(p, t!("connect_loading"))] };
    let mut rows: Vec<El> = Vec::new();
    for c in &list.connections {
        rows.push(connection(s, p, c));
    }
    if rows.is_empty() {
        rows.push(empty(p, "conn-none", t!("connect_none")));
    }
    let mut out = vec![card(
        p,
        "conn-list",
        Some(t!("connect_title")),
        Some(t!("connect_hint").into()),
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
            t!("connect_new"),
            Some(t!("connect_new_hint").into()),
            vec![add("conn-add-gmail", "Gmail", Adding::Gmail), add("conn-add-url", t!("connect_add_by_address"), Adding::Address)],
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
        controls.push(button(p, &format!("conn-signin-{}", c.id), t!("connect_sign_in"), Variant::Submit, None, true).on_press(move |s: &mut Host| s.connection_sign_in(id.clone())));
    }
    let id = c.id.clone();
    controls.push(
        button(p, &format!("conn-tools-{}", c.id), if open { t!("connect_close") } else { t!("connect_tools") }, Variant::Ghost, None, true).on_press(move |s: &mut Host| {
            let f = &mut s.settings.connect;
            f.open = if f.open.as_deref() == Some(id.as_str()) { None } else { Some(id.clone()) };
        }),
    );
    let (id, name) = (c.id.clone(), c.name.clone());
    controls.push(button(p, &format!("conn-del-{}", c.id), t!("connect_remove"), Variant::GhostMuted, None, true).on_press(move |s: &mut Host| {
        s.asking = Some(Ask::Yes {
            title: t!("connect_remove_title").into(),
            words: t!("connect_remove_words", name = name),
            yes: t!("connect_remove"),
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
        tools = tools.child(text(t!("connect_no_tools")).font(type_::LABEL).color(p.muted));
    }
    for t in &c.tools {
        let (cid, tname, on) = (c.id.clone(), t.name.clone(), t.enabled);
        let mut words = t.description.clone().unwrap_or_default();
        if t.here {
            words = t!("connect_tool_here", description = words);
        }
        tools = tools.child(item(
            p,
            &format!("tool-{}", t.name),
            None,
            t.title.clone().unwrap_or_else(|| t.name.clone()),
            Some(words.chars().take(160).collect()),
            vec![button(p, &format!("tool-switch-{}", t.name), if on { t!("connect_on") } else { t!("connect_off") }, if on { Variant::Neutral } else { Variant::GhostMuted }, None, true)
                .on_press(move |s: &mut Host| s.switch_tool(cid.clone(), tname.clone(), !on))],
        ));
    }
    let cid = c.id.clone();
    tools = tools.child(
        row().key("conn-tools-actions").w_full().child(spacer()).child(
            button(p, "conn-refresh", t!("connect_refresh"), Variant::Ghost, None, true).on_press(move |s: &mut Host| s.refresh_connection(cid.clone())),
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
        .child(button(p, &format!("{key}-cancel"), t!("connect_cancel"), Variant::Ghost, None, true).on_press(cancel))
        .child(button(p, &format!("{key}-save"), save, Variant::Submit, None, true).on_press(then))
}

fn gmail_form(p: &Pal, f: &Connect, redirect: &str) -> El {
    col()
        .key("conn-gmail")
        .w_full()
        .px(16.0).py(16.0)
        .gap(8.0)
        .child(
            text(t!("connect_gmail_hint", redirect = redirect))
            .font(type_::LABEL)
            .color(p.muted)
            .wrap(),
        )
        .child(panels::field(p, "conn-client-id", t!("connect_client_id"), &f.client_id, false, |s| &mut s.settings.connect.client_id))
        .child(panels::field(p, "conn-client-secret", t!("connect_client_secret"), &f.client_secret, false, |s| &mut s.settings.connect.client_secret))
        .child(actions(p, "conn-gmail-actions", t!("connect_add_and_sign_in"), Host::add_connection, |s| s.settings.connect.adding = Adding::Nothing))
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
        .child(panels::field(p, "conn-url", t!("connect_url"), &f.url, false, |s| &mut s.settings.connect.url))
        .child(panels::field(p, "conn-name", t!("connect_name_optional"), &f.name, false, |s| &mut s.settings.connect.name))
        .child(
            row()
                .key("conn-auth")
                .gap(8.0)
                .child(choice("conn-auth-none", t!("connect_auth_none"), ConnectionAuth::None))
                .child(choice("conn-auth-token", t!("connect_token"), ConnectionAuth::Token))
                .child(choice("conn-auth-oauth", t!("connect_auth_browser"), ConnectionAuth::Oauth)),
        );
    match f.auth {
        ConnectionAuth::Token => form = form.child(panels::field(p, "conn-token", t!("connect_token"), &f.token, false, |s| &mut s.settings.connect.token)),
        ConnectionAuth::Oauth => {
            form = form.child(
                text(t!("connect_oauth_hint"))
                    .font(type_::LABEL)
                    .color(p.muted)
                    .wrap(),
            );
            form = form
                .child(panels::field(p, "conn-client-id", t!("connect_client_id_optional"), &f.client_id, false, |s| &mut s.settings.connect.client_id))
                .child(panels::field(p, "conn-client-secret", t!("connect_client_secret_optional"), &f.client_secret, false, |s| &mut s.settings.connect.client_secret));
        }
        _ => {}
    }
    form.child(actions(p, "conn-address-actions", t!("connect_add"), Host::add_connection, |s| s.settings.connect.adding = Adding::Nothing))
}

pub fn vault(s: &Host, p: &Pal) -> Vec<El> {
    let f = &s.settings.connect;
    let Some(keys) = &f.keys else { return vec![panels::faint(p, t!("connect_loading"))] };
    let mut rows: Vec<El> = keys
        .keys
        .iter()
        .map(|k| {
            let (id, name) = (k.id.clone(), k.name.clone());
            let place = match k.placement {
                KeyPlacement::Header => t!("connect_place_header", param = k.param.clone().unwrap_or_default()),
                KeyPlacement::Query => t!("connect_place_query", param = k.param.clone().unwrap_or_default()),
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
                vec![button(p, &format!("key-del-{}", k.id), t!("connect_remove"), Variant::GhostMuted, None, true).on_press(move |s: &mut Host| {
                    s.asking = Some(Ask::Yes {
                        title: t!("connect_key_remove_title").into(),
                        words: t!("connect_key_remove_words", name = name),
                        yes: t!("connect_remove"),
                        then: YesFor::DeleteVaultKey(id.clone()),
                    });
                })],
            )
        })
        .collect();
    if rows.is_empty() {
        rows.push(empty(p, "keys-none", t!("connect_keys_none")));
    }
    let mut out = vec![card(
        p,
        "keys",
        Some(t!("connect_keys_title")),
        Some(t!("connect_keys_hint").into()),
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
            .child(panels::field(p, "key-name", t!("connect_key_name"), &f.key_name, false, |s| &mut s.settings.connect.key_name))
            .child(panels::field(p, "key-origin", t!("connect_key_origin"), &f.key_origin, false, |s| &mut s.settings.connect.key_origin))
            .child(
                row()
                    .key("key-place")
                    .gap(8.0)
                    .child(choice("key-place-bearer", "Bearer", KeyPlacement::Bearer))
                    .child(choice("key-place-header", t!("connect_key_in_header"), KeyPlacement::Header))
                    .child(choice("key-place-query", t!("connect_key_in_query"), KeyPlacement::Query)),
            );
        if f.key_placement != KeyPlacement::Bearer {
            form = form.child(panels::field(p, "key-param", t!("connect_key_param"), &f.key_param, false, |s| &mut s.settings.connect.key_param));
        }
        form.child(panels::field(p, "key-secret", t!("connect_key_secret"), &f.key_secret, false, |s| &mut s.settings.connect.key_secret))
            .child(panels::field(p, "key-note", t!("connect_key_note"), &f.key_note, false, |s| &mut s.settings.connect.key_note))
            .child(actions(p, "key-actions", t!("connect_save"), Host::add_vault_key, |s| s.settings.connect.key_form = false))
    } else {
        item(
            p,
            "key-add",
            None,
            t!("connect_key_new"),
            None,
            vec![button(p, "key-add-open", t!("connect_key_add"), Variant::Neutral, None, true).on_press(|s: &mut Host| {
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
        self.load_vault_logins();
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

    pub(crate) fn connection_sign_in(&self, id: String) {
        let api = self.api.clone();
        self.job(async move {
            let url = api.connection_sign_in(&id).await?.url;
            open_in_browser(&url)?;
            Ok(Loaded::Said(t!("connect_finish_sign_in").into()))
        });
    }

    pub(crate) fn refresh_connection(&self, id: String) {
        let api = self.api.clone();
        self.job(async move {
            api.refresh_connection(&id).await?;
            Ok(Loaded::Connections(api.connections().await?))
        });
    }

    pub(crate) fn switch_tool(&self, id: String, tool: String, enabled: bool) {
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
pub(crate) fn open_in_browser(url: &str) -> anyhow::Result<()> {
    anyhow::ensure!(url.starts_with("https://") || url.starts_with("http://"), "the sign-in address is not a web address");
    crate::system_open::open(url)?;
    Ok(())
}

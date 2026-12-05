//! The bot page's Slack, Discord and Teams sections: the owner pastes the app's tokens, then pairs their own account by
//! sending the app the code shown here in a direct message. Once paired, what they write to the app reaches this bot
//! and its answers come back there.

use protocol::ChatAppLink;
use rune::tok::type_;
use rune::{El, col, row, text};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

use crate::Host;
use crate::botpage::section_title;
use crate::panels::{self, BotPanel, ChatAppPanel, Loaded};

/// Which app a section is for.
#[derive(Clone, Copy, PartialEq)]
pub enum App {
    Slack,
    Discord,
    Teams,
}

impl App {
    pub const ALL: [App; 3] = [App::Slack, App::Discord, App::Teams];

    /// The name the server's routes and the keys use.
    pub fn key(self) -> &'static str {
        match self {
            App::Slack => "slack",
            App::Discord => "discord",
            App::Teams => "teams",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            App::Slack => "Slack",
            App::Discord => "Discord",
            App::Teams => "Teams",
        }
    }
}

impl BotPanel {
    pub fn app(&self, app: App) -> &ChatAppPanel {
        match app {
            App::Slack => &self.slack,
            App::Discord => &self.discord,
            App::Teams => &self.teams,
        }
    }

    fn app_mut(&mut self, app: App) -> &mut ChatAppPanel {
        match app {
            App::Slack => &mut self.slack,
            App::Discord => &mut self.discord,
            App::Teams => &mut self.teams,
        }
    }
}

impl Host {
    /// Read quietly: only the bot's owner has a link to see.
    pub(crate) fn load_chat_app(&self, bot: String, app: App) {
        let api = self.api.clone();
        self.job(async move {
            Ok(match api.chat_app(&bot, app.key()).await {
                Ok(link) => Loaded::ChatApp(bot, app, link),
                Err(_) => Loaded::Done,
            })
        });
    }

    pub(crate) fn chat_app_loaded(&mut self, bot: String, app: App, link: Option<ChatAppLink>) {
        if self.bot_panel.bot != bot {
            return;
        }
        let panel = self.bot_panel.app_mut(app);
        if link.is_some() {
            panel.token = panels::edit("");
            panel.app_token = panels::edit("");
            panel.app_id = panels::edit("");
            panel.tenant = panels::edit("");
        }
        panel.link = Some(link);
        self.bot_panel.busy = false;
    }

    pub(crate) fn connect_chat_app(&mut self, app: App) {
        let panel = self.bot_panel.app(app);
        let (token, app_token) = (panel.token.text.trim().to_owned(), panel.app_token.text.trim().to_owned());
        let (app_id, tenant) = (panel.app_id.text.trim().to_owned(), panel.tenant.text.trim().to_owned());
        if token.is_empty() || (app == App::Slack && app_token.is_empty()) || (app == App::Teams && app_id.is_empty()) {
            self.said = Some(match app {
                App::Slack => "Önce Slack uygulamasının iki jetonunu da yapıştırın.".into(),
                App::Discord => "Önce Discord botunun jetonunu yapıştırın.".into(),
                App::Teams => "Önce Azure botunun Uygulama Kimliğini ve istemci gizli anahtarını yazın.".into(),
            });
            return;
        }
        let (api, bot) = (self.api.clone(), self.bot_panel.bot.clone());
        self.bot_panel.busy = true;
        self.job(async move {
            let given = protocol::ConnectChatApp {
                token,
                app_token: (!app_token.is_empty()).then_some(app_token),
                app_id: (!app_id.is_empty()).then_some(app_id),
                tenant: (!tenant.is_empty()).then_some(tenant),
            };
            Ok(Loaded::ChatApp(bot.clone(), app, Some(api.connect_chat_app(&bot, app.key(), &given).await?)))
        });
    }

    pub(crate) fn pair_chat_app(&mut self, app: App) {
        let (api, bot) = (self.api.clone(), self.bot_panel.bot.clone());
        self.job(async move { Ok(Loaded::ChatApp(bot.clone(), app, Some(api.pair_chat_app(&bot, app.key()).await?))) });
    }

    pub(crate) fn disconnect_chat_app(&mut self, app: App) {
        let (api, bot) = (self.api.clone(), self.bot_panel.bot.clone());
        self.job(async move {
            api.disconnect_chat_app(&bot, app.key()).await?;
            Ok(Loaded::ChatApp(bot, app, None))
        });
        self.said = Some(format!("{} bağlantısı kesildi.", app.label()));
    }
}

fn token_field(app: App) -> fn(&mut Host) -> &mut rune::TextEdit {
    match app {
        App::Slack => |s| &mut s.bot_panel.slack.token,
        App::Discord => |s| &mut s.bot_panel.discord.token,
        App::Teams => |s| &mut s.bot_panel.teams.token,
    }
}

pub fn section(p: &Pal, f: &BotPanel, app: App, link: Option<&ChatAppLink>) -> El {
    let key = app.key();
    let hint = |words: &str| text(words.to_owned()).font(type_::LABEL).color(p.muted).wrap();
    let mut c = col().key(key).w_full().gap(6.0).child(section_title(p, &format!("t-{key}"), app.label()));
    let Some(link) = link else {
        let intro = match app {
            App::Slack => "Botla Slack'ten konuşun: api.slack.com/apps'te uygulama açın, Socket Mode'u açın, Bot User OAuth Token'ı (xoxb-) ve connections:write izinli App-Level Token'ı (xapp-) buraya yapıştırın.",
            App::Discord => "Botla Discord'dan konuşun: discord.com/developers'ta bir bot açın, Bot sayfasında MESSAGE CONTENT INTENT'i açın ve bot jetonunu buraya yapıştırın.",
            App::Teams => "Botla Teams'ten konuşun: Azure'da bir Azure Bot kaynağı açın (Microsoft Teams kanalını etkinleştirin), uygulamanın Uygulama Kimliğini ve Certificates & secrets sayfasındaki istemci gizli anahtarının değerini buraya yazın. Tek kiracılı bot için Kiracı Kimliğini de yazın; çok kiracılı botta boş bırakın.",
        };
        let panel = f.app(app);
        let label = match app {
            App::Slack => "Bot jetonu (xoxb-)",
            App::Teams => "İstemci gizli anahtarı",
            App::Discord => "Jeton",
        };
        if app == App::Teams {
            c = c.child(hint(intro)).child(panels::field(p, "teams-app-id", "Uygulama Kimliği (Microsoft App ID)", &panel.app_id, false, |s| &mut s.bot_panel.teams.app_id));
        } else {
            c = c.child(hint(intro));
        }
        c = c.child(panels::field(p, &format!("{key}-token"), label, &panel.token, false, token_field(app)));
        if app == App::Slack {
            c = c.child(panels::field(p, "slack-app-token", "Uygulama jetonu (xapp-)", &panel.app_token, false, |s| &mut s.bot_panel.slack.app_token));
        }
        if app == App::Teams {
            c = c.child(panels::field(p, "teams-tenant", "Kiracı Kimliği (isteğe bağlı)", &panel.tenant, false, |s| &mut s.bot_panel.teams.tenant));
        }
        return c.child(
            row()
                .key(format!("{key}-connect"))
                .w_full()
                .child(button(p, &format!("{key}-connect-btn"), "Bağla", Variant::Neutral, None, !f.busy).on_press(move |s: &mut Host| s.connect_chat_app(app))),
        );
    };
    c = c.child(text(if app == App::Teams { format!("Azure botu {} bağlı", link.name) } else { format!("{} bağlı", link.name) }).color(p.text));
    if let Some(why) = &link.error {
        let lead = if app == App::Teams { "Sorun" } else { "Dinlemiyor" };
        c = c.child(text(format!("{lead}: {why}")).font(type_::LABEL).color(p.danger).wrap());
    }
    if let Some(endpoint) = &link.endpoint {
        // Teams only calls a public HTTPS address; a server that does not know its own gives the path alone.
        let whole = !endpoint.starts_with('/');
        c = c
            .child(hint(
                "Azure Bot kaynağının Configuration sayfasında Messaging endpoint alanına şu adresi yapıştırın. Teams botu yalnızca herkese açık bir HTTPS adresinden çağırabilir: sunucunuz barındırılıyorsa ya da bir tünelin arkasındaysa çalışır, yalnızca bu bilgisayarda çalışırsa çalışmaz.",
            ))
            .child(text(endpoint.clone()).font(type_::LABEL).color(p.text).wrap());
        if !whole {
            c = c.child(hint("Sunucu herkese açık adresini bilmiyor: bu yolun önüne sunucunun herkese açık adresini (https://…) ekleyin."));
        }
    }
    match (&link.paired, &link.pair_code) {
        (Some(who), _) => {
            c = c.child(hint(&format!(
                "Eşlenen hesap: {who}. Uygulamaya özel mesajla (Teams'te birebir sohbette) yazdıklarınız bu bota gider; !new yeni sohbet açar, !stop işi durdurur."
            )));
        }
        (None, Some(code)) => {
            c = c
                .child(hint(&format!(
                    "{} içinde {} şunu yazın. Kod 15 dakika geçerli ve bir kez kullanılır.",
                    app.label(),
                    if app == App::Teams { "botla birebir sohbette" } else { "uygulamaya özel mesajla" }
                )))
                .child(text(format!("pair {code}")).font(type_::TITLE).color(p.text));
        }
        (None, None) => {
            c = c.child(hint("Eşleme kodunun süresi doldu; yenisini alın."));
        }
    }
    let renew = if link.paired.is_some() { "Başka hesap eşle" } else { "Yeni kod" };
    c.child(
        row()
            .key(format!("{key}-actions"))
            .gap(8.0)
            .child(button(p, &format!("{key}-pair"), renew, Variant::Neutral, None, true).on_press(move |s: &mut Host| s.pair_chat_app(app)))
            .child(button(p, &format!("{key}-disconnect"), "Bağlantıyı kes", Variant::Neutral, None, true).on_press(move |s: &mut Host| s.disconnect_chat_app(app))),
    )
}

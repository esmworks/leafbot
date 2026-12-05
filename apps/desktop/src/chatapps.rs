//! The bot page's Slack and Discord sections: the owner pastes the app's tokens, then pairs their own account by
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
}

impl App {
    pub const ALL: [App; 2] = [App::Slack, App::Discord];

    /// The name the server's routes and the keys use.
    pub fn key(self) -> &'static str {
        match self {
            App::Slack => "slack",
            App::Discord => "discord",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            App::Slack => "Slack",
            App::Discord => "Discord",
        }
    }
}

impl BotPanel {
    pub fn app(&self, app: App) -> &ChatAppPanel {
        match app {
            App::Slack => &self.slack,
            App::Discord => &self.discord,
        }
    }

    fn app_mut(&mut self, app: App) -> &mut ChatAppPanel {
        match app {
            App::Slack => &mut self.slack,
            App::Discord => &mut self.discord,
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
        }
        panel.link = Some(link);
        self.bot_panel.busy = false;
    }

    pub(crate) fn connect_chat_app(&mut self, app: App) {
        let panel = self.bot_panel.app(app);
        let (token, app_token) = (panel.token.text.trim().to_owned(), panel.app_token.text.trim().to_owned());
        if token.is_empty() || (app == App::Slack && app_token.is_empty()) {
            self.said = Some(match app {
                App::Slack => "Önce Slack uygulamasının iki jetonunu da yapıştırın.".into(),
                App::Discord => "Önce Discord botunun jetonunu yapıştırın.".into(),
            });
            return;
        }
        let (api, bot) = (self.api.clone(), self.bot_panel.bot.clone());
        self.bot_panel.busy = true;
        self.job(async move {
            let app_token = (!app_token.is_empty()).then_some(app_token.as_str());
            Ok(Loaded::ChatApp(bot.clone(), app, Some(api.connect_chat_app(&bot, app.key(), &token, app_token).await?)))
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
        };
        let panel = f.app(app);
        let label = if app == App::Slack { "Bot jetonu (xoxb-)" } else { "Jeton" };
        c = c.child(hint(intro)).child(panels::field(p, &format!("{key}-token"), label, &panel.token, false, token_field(app)));
        if app == App::Slack {
            c = c.child(panels::field(p, "slack-app-token", "Uygulama jetonu (xapp-)", &panel.app_token, false, |s| &mut s.bot_panel.slack.app_token));
        }
        return c.child(
            row()
                .key(format!("{key}-connect"))
                .w_full()
                .child(button(p, &format!("{key}-connect-btn"), "Bağla", Variant::Neutral, None, !f.busy).on_press(move |s: &mut Host| s.connect_chat_app(app))),
        );
    };
    c = c.child(text(format!("{} bağlı", link.name)).color(p.text));
    if let Some(why) = &link.error {
        c = c.child(text(format!("Dinlemiyor: {why}")).font(type_::LABEL).color(p.danger).wrap());
    }
    match (&link.paired, &link.pair_code) {
        (Some(who), _) => {
            c = c.child(hint(&format!(
                "Eşlenen hesap: {who}. Uygulamaya özel mesajla yazdıklarınız bu bota gider; !new yeni sohbet açar, !stop işi durdurur."
            )));
        }
        (None, Some(code)) => {
            c = c
                .child(hint(&format!(
                    "{} içinde uygulamaya özel mesajla şunu yazın. Kod 15 dakika geçerli ve bir kez kullanılır.",
                    app.label()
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

//! Uygulamalar: the pages the bots made that the person keeps. Each opens in the browser at the address the server
//! gives it, which opens that page and its data only; the page keeps its data on the server. A page a bot shows in a
//! chat comes as a card with the same two things: open it, and keep it here.

use protocol::PageApp;
use rune::tok::type_;
use rune::{El, TextStyle, col, icon, row, text};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

use crate::botpage::page;
use crate::panels::{self, Loaded};
use crate::shell::LAYOUT_GRID;
use crate::text::{plural, t};
use crate::ui::{Ask, YesFor};
use crate::Host;

#[derive(Default)]
pub struct Apps {
    /// Whether the list was read since the app connected.
    pub read: bool,
    pub list: Vec<PageApp>,
}

impl Apps {
    /// Whether the person keeps the page `id` among their apps.
    pub fn saved(&self, id: &str) -> bool {
        self.list.iter().any(|a| a.id == id)
    }
}

impl Host {
    pub(crate) fn ask_apps(&self) {
        let api = self.api.clone();
        self.job(async move { Ok(Loaded::Apps(api.apps().await?.apps)) });
    }

    /// Reads the list for the page cards, saying nothing when it cannot: an older server has no apps.
    pub(crate) fn ask_apps_quietly(&self) {
        let api = self.api.clone();
        self.spawn(async move { api.apps().await.ok().map(|a| crate::Incoming::Panel(Loaded::Apps(a.apps))) });
    }

    pub(crate) fn apps_loaded(&mut self, list: Vec<PageApp>) {
        self.apps.read = true;
        self.apps.list = list;
    }

    /// Opens a page in the browser: the server's address with the page's own path.
    pub(crate) fn open_page(&mut self, link: &str) {
        let url = format!("{}{link}", self.api.endpoint().base);
        if let Err(e) = std::process::Command::new("open").arg(&url).spawn() {
            self.say(t!("apps_open_failed", error = e), None);
        }
    }

    /// Keeps a page shown in a chat among the person's apps.
    pub(crate) fn keep_page(&mut self, id: String) {
        let api = self.api.clone();
        self.act(async move {
            api.save_app(&id).await?;
            Ok(Loaded::Apps(api.apps().await?.apps))
        });
        self.say(t!("apps_saved"), None);
    }

    fn ask_delete_app(&mut self, id: &str) {
        let Some(a) = self.apps.list.iter().find(|a| a.id == id) else { return };
        self.asking = Some(Ask::Yes {
            title: t!("apps_delete_title").into(),
            words: t!("apps_delete_words", name = a.name),
            yes: t!("apps_delete"),
            then: YesFor::DeleteApp(a.id.clone()),
        });
    }

    pub(crate) fn app_deleted(&self, id: String) {
        let api = self.api.clone();
        self.act(async move {
            api.delete_app(&id).await?;
            Ok(Loaded::Apps(api.apps().await?.apps))
        });
    }
}

pub fn view(s: &Host, p: &Pal, header: El) -> El {
    let a = &s.apps;
    let mut sections: Vec<El> = Vec::new();
    if !a.read {
        sections.push(panels::faint(p, t!("apps_reading")));
    } else if a.list.is_empty() {
        sections.push(
            col()
                .key("apps-empty")
                .w_full()
                .px(20.0)
                .py(18.0)
                .gap(6.0)
                .radius(16.0)
                .border(1.0, p.border_muted)
                .child(text(t!("apps_none")).font(TextStyle::new(15.0, 600.0)).color(p.text))
                .child(text(t!("apps_none_hint")).color(p.muted).wrap()),
        );
    } else {
        let mut list = col().key("apps-list").w_full().gap(8.0);
        for app in &a.list {
            list = list.child(app_row(s, p, app));
        }
        sections.push(list);
    }
    page(s, p, header, sections)
}

fn app_row(s: &Host, p: &Pal, a: &PageApp) -> El {
    let bot = a
        .bot
        .as_deref()
        .and_then(|id| s.store.bots().iter().find(|b| b.id == id))
        .map(|b| b.name.clone())
        .unwrap_or_else(|| t!("apps_deleted_bot").into());
    let mut about = vec![bot, crate::routine::when_words(a.updated_at)];
    if a.kept > 0 {
        about.push(plural!("apps_kept", a.kept));
    }
    let (id, link) = (a.id.clone(), a.link.clone());
    row()
        .key(format!("app-{}", a.id))
        .w_full()
        .px(16.0)
        .py(12.0)
        .gap(12.0)
        .center_y()
        .radius(16.0)
        .fill(p.layer1)
        .border(1.0, p.border)
        .child(
            col()
                .key("app-icon")
                .w(40.0)
                .h(40.0)
                .radius(12.0)
                .fill(p.layer2)
                .center()
                .child(icon(&LAYOUT_GRID, 20.0).color(p.text)),
        )
        .child(
            col()
                .key("app-words")
                .grow(1.0)
                .min_w(0.0)
                .gap(2.0)
                .child(text(a.name.clone()).font(TextStyle::new(15.0, 600.0)).color(p.text).truncate())
                .child(text(about.join(" · ")).font(type_::LABEL).color(p.muted).truncate()),
        )
        .child(button(p, &format!("app-delete-{}", a.id), t!("apps_delete"), Variant::Neutral, None, true).on_press(move |s: &mut Host| s.ask_delete_app(&id)))
        .child(button(p, &format!("app-open-{}", a.id), t!("apps_open"), Variant::Submit, None, true).on_press(move |s: &mut Host| s.open_page(&link)))
}

/// The card of a page a bot showed: its title, open, and keep among the apps (or that it is kept).
pub fn card(s: &Host, p: &Pal, body: El, title: &str, app: &str, link: &str) -> El {
    let kept = s.apps.saved(app);
    let (id, link) = (app.to_owned(), link.to_owned());
    let head = row()
        .key("page-head")
        .w_full()
        .gap(12.0)
        .center_y()
        .child(
            col()
                .key("page-icon")
                .w(40.0)
                .h(40.0)
                .radius(12.0)
                .fill(p.layer2)
                .center()
                .child(icon(&LAYOUT_GRID, 20.0).color(p.text)),
        )
        .child(
            col()
                .key("page-words")
                .grow(1.0)
                .min_w(0.0)
                .gap(2.0)
                .child(text(title.to_owned()).font(TextStyle::new(15.0, 500.0)).color(p.text).wrap())
                .child(text(t!("apps_card_hint")).font(type_::LABEL).color(p.muted).wrap()),
        );
    let save = if kept {
        button(p, &format!("page-saved-{app}"), t!("apps_card_saved"), Variant::GhostMuted, None, false)
    } else {
        button(p, &format!("page-save-{app}"), t!("apps_card_save"), Variant::Neutral, None, true).on_press(move |s: &mut Host| s.keep_page(id.clone()))
    };
    let foot = row()
        .key("page-foot")
        .w_full()
        .gap(8.0)
        .center_y()
        .child(rune::spacer())
        .child(save)
        .child(button(p, &format!("page-open-{app}"), t!("apps_open"), Variant::Submit, None, true).on_press(move |s: &mut Host| s.open_page(&link)));
    body.child(head).child(foot)
}

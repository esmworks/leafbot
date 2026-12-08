//! Putting bots into a team space, and making a folder one. The list shows one side at a time, so a bot of the
//! person's own ("Ben") cannot be dragged into a space ("Takım"); this box lists the bots that may go there and moves
//! the ones chosen. A bot moved keeps its chats with its owner; the people in the space start their own with it.
//!
//! A folder already full of working bots can become a space whole, so a team starts from bots that know their work
//! instead of new ones. Only those who manage the server make spaces, so only they see that choice.

use crate::shell::{self, avatar};
use crate::spaces::Side;
use crate::text::{plural, t};
use crate::ui::{self, Ask, YesFor};
use crate::Host;
use protocol::{Bot, SpaceKind};
use rune::tok::type_;
use rune::{El, ScrollSpec, TextStyle, col, el, icon, row, spacer, text};
use rune_kit::Dialog;
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

/// The box that puts bots in a space: which space, and the bots chosen so far.
pub(crate) struct Pick {
    pub(crate) space: String,
    pub(crate) chosen: Vec<String>,
}

impl Host {
    /// The person's own bots that may go in the space: those on their side of the list. Someone else's bot that was
    /// only shared with them is not theirs to open to a team; one already in another space moves from its page, where
    /// leaving that space is asked about.
    pub(crate) fn space_candidates(&self, space: &str) -> Vec<&Bot> {
        let mut out: Vec<&Bot> = self
            .store
            .bots()
            .iter()
            .filter(|b| b.archived != Some(true) && b.group.as_deref() != Some(space))
            .filter(|b| self.is_mine(b) && self.space_of(b).is_none())
            .filter(|b| self.may_move_to(b, space))
            .collect();
        out.sort_by_key(|b| b.name.to_lowercase());
        out
    }

    pub(crate) fn open_space_pick(&mut self, space: String) {
        self.menu = None;
        self.space_pick = Some(Pick { space, chosen: vec![] });
    }

    fn flip_pick(&mut self, bot: &str) {
        let Some(pick) = &mut self.space_pick else { return };
        match pick.chosen.iter().position(|b| b == bot) {
            Some(at) => drop(pick.chosen.remove(at)),
            None => pick.chosen.push(bot.to_owned()),
        }
    }

    /// Moves the chosen bots. The box already said who will be able to talk with them, so each is not asked again.
    fn move_picked(&mut self) {
        let Some(pick) = self.space_pick.take() else { return };
        for bot in pick.chosen {
            self.move_to(bot, Some(pick.space.clone()));
        }
    }

    /// Asks before a folder becomes a team space.
    pub(crate) fn ask_folder_to_space(&mut self, folder: String) {
        let Some(g) = self.store.groups().iter().find(|g| g.id == folder) else { return };
        // Archived bots go too, so they are counted.
        let bots = self.store.bots().iter().filter(|b| b.group.as_deref() == Some(folder.as_str())).count();
        let words = format!("{} {}", plural!("spaces_convert_words", bots, name = g.name), t!("spaces_convert_hint"));
        self.menu = None;
        self.asking = Some(Ask::Yes { title: t!("spaces_convert").into(), words, yes: t!("spaces_convert_yes"), then: YesFor::FolderToSpace(folder) });
    }

    /// Makes the folder a secret space with the person in it, so only they and the server's other managers see its
    /// bots until people are added.
    pub(crate) fn folder_to_space(&mut self, folder: String) {
        let api = self.api.clone();
        let change = protocol::EditGroup { kind: Some(SpaceKind::Secret), ..Default::default() };
        self.act(async move { Ok(crate::panels::Loaded::SpaceFromFolder(api.edit_group(&folder, &change).await?)) });
    }

    /// The server made the folder a space: the list turns to the team's side, where it now is. Only once it answered,
    /// so a refusal leaves the list as it was.
    pub(crate) fn space_from_folder(&mut self, group: protocol::Group) {
        self.store.apply(protocol::ServerMsg::Group { rev: 0, group });
        self.show_side(Side::Team);
        self.say(t!("spaces_converted"), None);
    }

    /// Where a bot is now, as the box names it.
    fn place_words(&self, bot: &Bot) -> String {
        match bot.group.as_deref().and_then(|g| self.store.groups().iter().find(|x| x.id == g)) {
            Some(g) => g.name.clone(),
            None => t!("shell_section_private").to_owned(),
        }
    }
}

/// The "Bot ekle" box over the window.
pub(crate) fn dialog(s: &Host, p: &Pal) {
    let Some(pick) = &s.space_pick else { return };
    let Some(space) = s.store.groups().iter().find(|g| g.id == pick.space) else { return };
    let me = s.me.as_ref().map(|m| m.id.as_str());
    let others = space.members.iter().filter(|m| Some(m.as_str()) != me).count();
    let mut words = t!("spaces_pick_words").to_owned();
    if others > 0 {
        words = format!("{words} {}", plural!("spaces_pick_open", others, space = space.name));
    } else {
        words = format!("{words} {}", t!("spaces_pick_nobody"));
    }
    let bots = s.space_candidates(&pick.space);
    let mut body = col().key("pick-body").w_full().px(20.0).pb(20.0).gap(16.0);
    if bots.is_empty() {
        body = body.child(text(t!("spaces_pick_none")).font(type_::LABEL).color(p.muted).wrap());
    } else {
        let mut list = col().key("pick-bots").w_full();
        for (i, bot) in bots.iter().enumerate() {
            if i > 0 {
                list = list.child(el().key(format!("pick-rule-{}", bot.id)).w_full().h(1.0).fill(p.border));
            }
            let on = pick.chosen.contains(&bot.id);
            let id = bot.id.clone();
            let names = col()
                .key(format!("pick-names-{}", bot.id))
                .shrink()
                .min_w(0.0)
                .child(text(bot.name.clone()).font(TextStyle::new(14.0, 500.0)).color(p.text).truncate())
                .child(text(s.place_words(bot)).font(TextStyle::new(12.0, 400.0)).color(p.muted).truncate());
            list = list.child(
                row()
                    .key(format!("pick-{}", bot.id))
                    .role("checkbox")
                    .label(bot.name.clone())
                    .w_full()
                    .min_h(48.0)
                    .px(12.0)
                    .py(6.0)
                    .gap(12.0)
                    .center_y()
                    .hover(shell::soft(p))
                    .child(avatar(bot, 28.0))
                    .child(names)
                    .child(spacer())
                    .child(shell::switch(p, "pick-switch", on))
                    .on_press(move |s: &mut Host| s.flip_pick(&id)),
            );
        }
        body = body.child(
            el().key("pick-box").w_full().radius(14.0).border(1.0, p.border).child(
                col().key("pick-scroll").w_full().max_h(360.0).scroll(ScrollSpec { stick_bottom: false }).child(list),
            ),
        );
    }
    let n = pick.chosen.len();
    let yes = if n == 0 { t!("spaces_pick_move_none").to_owned() } else { plural!("spaces_pick_move", n) };
    body = body.child(
        row()
            .key("pick-actions")
            .w_full()
            .gap(8.0)
            .child(spacer())
            .child(button(p, "pick-cancel", t!("ui_cancel"), Variant::Ghost, None, true).on_press(|s: &mut Host| s.space_pick = None))
            .child(button(p, "pick-move", &yes, Variant::Submit, None, n > 0).on_press(|s: &mut Host| s.move_picked())),
    );
    let dialog = Dialog::new("space-pick", t!("spaces_pick_title", space = space.name))
        .open(true)
        .fit()
        .width(440.0)
        .close_button(false)
        .description(words)
        .on_close(|s: &mut Host| s.space_pick = None)
        .child(body);
    ui::mount(p, |k, layer| dialog.build(k, layer));
}

/// Under an empty space in the list: the way in for bots, since none can be dragged there from the other side.
pub(crate) fn add_hint(p: &Pal, space: &str) -> El {
    let id = space.to_owned();
    row()
        .key(format!("hint-{space}"))
        .role("button")
        .label(t!("spaces_pick_add"))
        .mx(8.0)
        .my(4.0)
        .px(12.0)
        .py(12.0)
        .gap(6.0)
        .radius(16.0)
        .border(1.0, p.border)
        .border_dash(4.0, 4.0)
        .center()
        .hover(shell::soft(p))
        .child(icon(&shell::PLUS, 14.0).color(p.muted))
        .child(text(t!("spaces_pick_add")).font(TextStyle::new(12.0, 500.0)).color(p.muted))
        .on_press(move |s: &mut Host| s.open_space_pick(id.clone()))
}

/// Beside a space's heading in the list, when the person has bots that may go in it.
pub(crate) fn add_button(p: &Pal, space: &str) -> El {
    let id = space.to_owned();
    el().key(format!("space-add-{space}"))
        .role("button")
        .label(t!("spaces_pick_add"))
        .w(20.0)
        .h(20.0)
        .radius(6.0)
        .center()
        .hover(shell::soft(p))
        .child(icon(&shell::PLUS, 14.0).color(p.muted))
        .on_press(move |s: &mut Host| s.open_space_pick(id.clone()))
}

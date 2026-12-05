//! Tablolar: the tables a bot keeps its data in, on the bot's page. A table pressed opens its rows in a plain grid
//! under it (the newest first); the person can delete a whole table, which a bot cannot.

use protocol::{BotTable, ColumnKind, TableRows};
use rune::tok::type_;
use rune::{El, ScrollSpec, TextStyle, col, el, row, spacer, text};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

use crate::botpage::section_title;
use crate::panels::{self, BotPanel, Loaded};
use crate::ui::{Ask, YesFor};
use crate::{Host, shell};

/// How many rows the grid reads and shows: what one call of the server gives.
const SHOWN: usize = 200;
/// The widest the grid's box grows before it scrolls.
const GRID_H: f32 = 360.0;

/// The table open under the list, with its rows once read.
pub struct TableOpen {
    pub id: String,
    pub rows: Option<TableRows>,
}

impl Host {
    /// Read quietly: a bot that is someone else's has none to show.
    pub(crate) fn load_tables(&self, bot: String) {
        let api = self.api.clone();
        self.job(async move {
            Ok(match api.bot_tables(&bot).await {
                Ok(l) => Loaded::BotTables(bot, l.tables),
                Err(_) => Loaded::BotTables(bot, vec![]),
            })
        });
    }

    pub(crate) fn tables_loaded(&mut self, bot: String, list: Vec<BotTable>) {
        if self.bot_panel.bot != bot {
            return;
        }
        // An open table that is gone (dropped elsewhere) closes.
        if self.bot_panel.table_open.as_ref().is_some_and(|o| !list.iter().any(|t| t.id == o.id)) {
            self.bot_panel.table_open = None;
        }
        // For headless checks: `--table <name>` opens that table once the list is read.
        let want = crate::arg("--table").and_then(|n| list.iter().find(|t| t.name == n).map(|t| t.id.clone()));
        let first = self.bot_panel.tables.is_none();
        self.bot_panel.tables = Some(list);
        if let (true, Some(id)) = (first, want) {
            self.toggle_table(&id);
        }
    }

    /// Opens a table under the list, or closes it when it is the one open.
    pub(crate) fn toggle_table(&mut self, id: &str) {
        if self.bot_panel.table_open.as_ref().is_some_and(|o| o.id == id) {
            self.bot_panel.table_open = None;
            return;
        }
        self.bot_panel.table_open = Some(TableOpen { id: id.to_owned(), rows: None });
        let (api, id) = (self.api.clone(), id.to_owned());
        self.job(async move { Ok(Loaded::TableOpened(api.table_rows(&id, 0, SHOWN).await?)) });
    }

    pub(crate) fn table_opened(&mut self, rows: TableRows) {
        if let Some(open) = self.bot_panel.table_open.as_mut().filter(|o| o.id == rows.table.id) {
            open.rows = Some(rows);
        }
    }

    fn ask_delete_table(&mut self, id: &str) {
        let Some(t) = self.bot_panel.tables.as_ref().and_then(|l| l.iter().find(|t| t.id == id)) else { return };
        self.asking = Some(Ask::Yes {
            title: "Tabloyu sil".into(),
            words: format!("\"{}\" tablosu ve içindeki {} satır silinsin mi? Bu tabloyu gösteren pano kutuları boş kalır. Geri alınamaz.", t.name, t.rows),
            yes: "Sil",
            then: YesFor::DeleteTable(t.id.clone()),
        });
    }

    pub(crate) fn table_deleted(&self, id: String) {
        let (api, bot) = (self.api.clone(), self.bot_panel.bot.clone());
        self.act(async move {
            api.delete_table(&id).await?;
            Ok(Loaded::BotTables(bot.clone(), api.bot_tables(&bot).await?.tables))
        });
    }
}

fn kind_words(k: ColumnKind) -> &'static str {
    match k {
        ColumnKind::Text => "metin",
        ColumnKind::Number => "sayı",
        ColumnKind::Date => "tarih",
        ColumnKind::Checkbox => "onay kutusu",
        ColumnKind::Choice => "seçenek",
        ColumnKind::Unknown => "?",
    }
}

/// `2026-12-10` as `10.12.2026`; anything else as it is.
pub(crate) fn day(iso: &str) -> String {
    match iso.split('-').collect::<Vec<_>>().as_slice() {
        [y, m, d] if y.len() == 4 && m.len() == 2 && d.len() == 2 => format!("{d}.{m}.{y}"),
        _ => iso.to_owned(),
    }
}

/// A cell as it is shown: a checkbox as a tick or a dash, a date the way the app writes dates.
fn shown(kind: ColumnKind, cell: &str) -> String {
    match (kind, cell) {
        (ColumnKind::Checkbox, "true") => "Evet".into(),
        (ColumnKind::Checkbox, "false") => "Hayır".into(),
        (ColumnKind::Date, c) => day(c),
        (ColumnKind::Number, c) => c.parse::<f64>().map_or_else(|_| c.to_owned(), crate::dashboards::number),
        (_, c) => c.to_owned(),
    }
}

pub(crate) fn section(p: &Pal, f: &BotPanel, list: &[BotTable]) -> El {
    let mut c = col().key("tables").w_full().gap(8.0).child(section_title(p, "t-tables", "Tablolar")).child(
        text("Botun düzenli tuttuğu veriler burada tablo olarak durur. Satırları botun kendisi ekler ve değiştirir; bir tabloyu tümüyle silmek yalnızca senin elinde.")
            .font(type_::LABEL)
            .color(p.muted)
            .wrap(),
    );
    if list.is_empty() {
        return c.child(panels::faint(p, "Henüz tablo yok."));
    }
    for t in list {
        let open = f.table_open.as_ref().filter(|o| o.id == t.id);
        let id = t.id.clone();
        let columns: Vec<&str> = t.columns.iter().map(|c| c.name.as_str()).collect();
        c = c.child(
            col()
                .key(format!("table-{}", t.id))
                .w_full()
                .gap(8.0)
                .px(12.0)
                .py(10.0)
                .radius(12.0)
                .border(1.0, if open.is_some() { p.border } else { p.border_muted })
                .child(
                    row()
                        .key(format!("table-head-{}", t.id))
                        .w_full()
                        .gap(10.0)
                        .center_y()
                        .role("button")
                        .label(t.name.clone())
                        .child(
                            col()
                                .key(format!("table-words-{}", t.id))
                                .grow(1.0)
                                .min_w(0.0)
                                .gap(2.0)
                                .child(text(t.name.clone()).font(TextStyle::new(14.0, 600.0)).color(p.text).truncate())
                                .child(text(format!("{} satır · {}", t.rows, columns.join(", "))).font(type_::LABEL).color(p.muted).truncate()),
                        )
                        .child(text(if open.is_some() { "Kapat" } else { "Aç" }).font(type_::LABEL).color(p.muted))
                        .on_press(move |s: &mut Host| s.toggle_table(&id)),
                )
                .children(open.map(|o| grid(p, t, o))),
        );
    }
    c
}

fn grid(p: &Pal, t: &BotTable, open: &TableOpen) -> El {
    let Some(page) = &open.rows else {
        return panels::faint(p, "Okunuyor…");
    };
    let cell = |key: String, words: String, head: bool| {
        el().key(key)
            .grow(1.0)
            .min_w(0.0)
            .px(8.0)
            .py(6.0)
            .child(text(words).font(if head { TextStyle::new(12.0, 600.0) } else { type_::LABEL }).color(if head { p.muted } else { p.text }).truncate())
    };
    let mut head = row().key(format!("grid-head-{}", t.id)).w_full().fill(shell::soft(p)).radius(8.0);
    for (i, c) in t.columns.iter().enumerate() {
        head = head.child(cell(format!("grid-h-{}-{i}", t.id), c.name.clone(), true).label(format!("{} ({})", c.name, kind_words(c.kind))));
    }
    let mut body = col().key(format!("grid-body-{}", t.id)).w_full().child(head);
    if page.rows.is_empty() {
        body = body.child(el().key(format!("grid-empty-{}", t.id)).px(8.0).py(10.0).child(panels::faint(p, "Tabloda satır yok.")));
    }
    for r in &page.rows {
        let mut line = row().key(format!("grid-row-{}", r.id)).w_full().border_sides([0.0, 0.0, 1.0, 0.0], p.border_muted);
        for (i, (c, words)) in t.columns.iter().zip(&r.cells).enumerate() {
            line = line.child(cell(format!("grid-c-{}-{i}", r.id), shown(c.kind, words), false));
        }
        body = body.child(line);
    }
    let mut out = col().key(format!("grid-{}", t.id)).w_full().gap(8.0).child(col().key(format!("grid-scroll-{}", t.id)).w_full().max_h(GRID_H).scroll(ScrollSpec { stick_bottom: false }).child(body));
    if t.rows as usize > page.rows.len() {
        out = out.child(text(format!("İlk {} satır gösteriliyor; tabloda {} satır var.", page.rows.len(), t.rows)).font(type_::LABEL).color(p.faint));
    }
    let id = t.id.clone();
    out.child(
        row()
            .key(format!("grid-actions-{}", t.id))
            .w_full()
            .child(spacer())
            .child(button(p, &format!("table-delete-{}", t.id), "Tabloyu sil", Variant::Neutral, None, true).on_press(move |s: &mut Host| s.ask_delete_table(&id))),
    )
}

//! Panolar: the dashboards the bots keep, each tile drawn from the values the server worked out: a number (with its
//! goal), bars, or a short list of rows. The app only draws; it never adds up a table itself.

use protocol::{Aggregate, Dashboard, Tile, TileShow};
use rune::tok::type_;
use rune::{El, TextStyle, col, el, row, text};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

use crate::botpage::{page, section_title};
use crate::panels::{self, Loaded};
use crate::ui::{Ask, YesFor};
use crate::{Host, shell};

/// The width of a number tile; the other tiles take the page's width.
const NUMBER_W: f32 = 208.0;
const BAR_H: f32 = 10.0;

#[derive(Default)]
pub struct Dashboards {
    /// Whether the list was read since the page opened.
    pub read: bool,
    pub list: Vec<Dashboard>,
}

impl Host {
    pub(crate) fn ask_dashboards(&self) {
        let api = self.api.clone();
        self.job(async move { Ok(Loaded::Dashboards(api.dashboards().await?.dashboards)) });
    }

    pub(crate) fn dashboards_loaded(&mut self, list: Vec<Dashboard>) {
        self.dashboards.read = true;
        self.dashboards.list = list;
    }

    fn ask_delete_dashboard(&mut self, id: &str) {
        let Some(d) = self.dashboards.list.iter().find(|d| d.id == id) else { return };
        self.asking = Some(Ask::Yes {
            title: "Panoyu sil".into(),
            words: format!("\"{}\" panosu silinsin mi? Gösterdiği tablolar kalır; bot isterse panoyu yeniden kurar.", d.name),
            yes: "Sil",
            then: YesFor::DeleteDashboard(d.id.clone()),
        });
    }

    pub(crate) fn dashboard_deleted(&self, id: String) {
        let api = self.api.clone();
        self.act(async move {
            api.delete_dashboard(&id).await?;
            Ok(Loaded::Dashboards(api.dashboards().await?.dashboards))
        });
    }
}

/// A number the way Turkish writes it: 1.234,5, at most two decimals.
pub(crate) fn number(v: f64) -> String {
    // `{:.2}` rounds an exact half to even (42.125 to 42.12); a person reads a half as rounding up.
    let fixed = format!("{:.2}", (v.abs() * 100.0).round() / 100.0);
    let (whole, frac) = fixed.split_once('.').unwrap_or((&fixed, "00"));
    let mut grouped = String::new();
    for (i, ch) in whole.chars().enumerate() {
        if i > 0 && (whole.len() - i) % 3 == 0 {
            grouped.push('.');
        }
        grouped.push(ch);
    }
    let frac = frac.trim_end_matches('0');
    let sign = if v < 0.0 && (whole != "0" || !frac.is_empty()) { "-" } else { "" };
    if frac.is_empty() { format!("{sign}{grouped}") } else { format!("{sign}{grouped},{frac}") }
}

/// What a bar's label says: a day as `10.12.2026`, a month as `12.2026`, an empty group as "(boş)".
fn bar_label(label: &str) -> String {
    if label.is_empty() {
        return "(boş)".into();
    }
    match label.split('-').collect::<Vec<_>>().as_slice() {
        [y, m] if y.len() == 4 && m.len() == 2 => format!("{m}.{y}"),
        _ => crate::tables::day(label),
    }
}

/// What a tile counts: rows, or a sum or an average of a column.
fn what(t: &Tile) -> String {
    match t.aggregate {
        Aggregate::Sum => format!("Toplam · {}", t.column),
        Aggregate::Avg => format!("Ortalama · {}", t.column),
        _ => "Satır sayısı".into(),
    }
}

pub fn view(s: &Host, p: &Pal, header: El) -> El {
    let d = &s.dashboards;
    let mut sections: Vec<El> = Vec::new();
    if !d.read {
        sections.push(panels::faint(p, "Okunuyor…"));
    } else if d.list.is_empty() {
        sections.push(
            col()
                .key("boards-empty")
                .w_full()
                .px(20.0)
                .py(18.0)
                .gap(6.0)
                .radius(16.0)
                .border(1.0, p.border_muted)
                .child(text("Henüz pano yok.").font(TextStyle::new(15.0, 600.0)).color(p.text))
                .child(
                    text("Botlar tuttukları tablolardan sayılar, grafikler ve kısa listeler içeren panolar kurabilir. Bir bottan, tuttuğu verilerin panosunu yapmasını isteyebilirsin.")
                        .color(p.muted)
                        .wrap(),
                ),
        );
    }
    for dash in &d.list {
        sections.push(dashboard(s, p, dash));
    }
    page(s, p, header, sections)
}

fn dashboard(s: &Host, p: &Pal, d: &Dashboard) -> El {
    let bot = s.store.bots().iter().find(|b| b.id == d.bot).map(|b| b.name.clone()).unwrap_or_else(|| "Silinmiş bot".into());
    let id = d.id.clone();
    let head = row()
        .key(format!("board-head-{}", d.id))
        .w_full()
        .gap(10.0)
        .center_y()
        .child(
            col()
                .key(format!("board-title-{}", d.id))
                .grow(1.0)
                .min_w(0.0)
                .child(section_title(p, &format!("board-name-{}", d.id), &d.name))
                .child(text(bot).font(type_::LABEL).color(p.muted).truncate()),
        )
        .child(button(p, &format!("board-delete-{}", d.id), "Panoyu sil", Variant::Neutral, None, true).on_press(move |s: &mut Host| s.ask_delete_dashboard(&id)));
    let mut tiles = row().key(format!("board-tiles-{}", d.id)).w_full().gap(12.0).flex_wrap();
    if d.tiles.is_empty() {
        tiles = tiles.child(panels::faint(p, "Bu panoda henüz kutu yok."));
    }
    for (i, t) in d.tiles.iter().enumerate() {
        tiles = tiles.child(tile(p, &format!("{}-{i}", d.id), t));
    }
    col().key(format!("board-{}", d.id)).w_full().gap(10.0).child(head).child(tiles)
}

fn frame(p: &Pal, key: &str, t: &Tile) -> El {
    let c = col().key(format!("tile-{key}")).gap(8.0).px(16.0).py(14.0).radius(16.0).fill(p.layer1).border(1.0, p.border);
    let c = if t.show == TileShow::Number { c.w(NUMBER_W) } else { c.w_full() };
    c.child(text(t.title.clone()).font(TextStyle::new(13.0, 600.0)).color(p.text).wrap())
}

fn tile(p: &Pal, key: &str, t: &Tile) -> El {
    let c = frame(p, key, t);
    if t.missing {
        return c.child(text("Bu kutunun tablosu ya da sütunu artık yok.").font(type_::LABEL).color(p.muted).wrap());
    }
    match t.show {
        TileShow::Number => number_tile(p, key, t, c),
        TileShow::Bar => bar_tile(p, key, t, c),
        TileShow::Rows => rows_tile(p, key, t, c),
        TileShow::Unknown => c.child(text("Bu kutu bu uygulama sürümüyle gösterilemiyor.").font(type_::LABEL).color(p.muted).wrap()),
    }
}

fn number_tile(p: &Pal, key: &str, t: &Tile, c: El) -> El {
    let big = t.value.map_or_else(|| "—".to_owned(), number);
    let mut c = c.child(text(big).font(TextStyle::new(28.0, 600.0)).color(p.text)).child(text(what(t)).font(type_::LABEL).color(p.muted).wrap());
    if let (Some(goal), Some(v)) = (t.goal.filter(|g| *g > 0.0), t.value) {
        let share = (v / goal).clamp(0.0, 1.0) as f32;
        c = c
            .child(row().key(format!("goal-{key}")).w_full().h(6.0).radius(3.0).fill(p.layer3).child(el().key(format!("goal-fill-{key}")).h(6.0).radius(3.0).fill(p.accent).w_frac(share)))
            .child(text(format!("Hedef {} · %{}", number(goal), number((v / goal * 100.0).round()))).font(type_::LABEL).color(p.muted));
    }
    c
}

fn bar_tile(p: &Pal, key: &str, t: &Tile, c: El) -> El {
    if t.bars.is_empty() {
        return c.child(panels::faint(p, "Gösterilecek veri yok."));
    }
    let max = t.bars.iter().map(|b| b.value).fold(0.0_f64, f64::max);
    let mut list = col().key(format!("bars-{key}")).w_full().gap(6.0);
    for (i, b) in t.bars.iter().enumerate() {
        let share = if max > 0.0 { (b.value.max(0.0) / max) as f32 } else { 0.0 };
        list = list.child(
            row()
                .key(format!("bar-{key}-{i}"))
                .w_full()
                .gap(10.0)
                .center_y()
                .label(format!("{}: {}", bar_label(&b.label), number(b.value)))
                .child(el().key(format!("bar-label-{key}-{i}")).w(110.0).child(text(bar_label(&b.label)).font(type_::LABEL).color(p.muted).truncate()))
                .child(
                    row()
                        .key(format!("bar-track-{key}-{i}"))
                        .grow(1.0)
                        .min_w(0.0)
                        .h(BAR_H)
                        .radius(BAR_H / 2.0)
                        .fill(p.layer3)
                        .child(el().key(format!("bar-fill-{key}-{i}")).h(BAR_H).radius(BAR_H / 2.0).fill(p.accent).w_frac(share)),
                )
                .child(el().key(format!("bar-value-{key}-{i}")).w(72.0).child(text(number(b.value)).font(type_::LABEL).color(p.text))),
        );
    }
    c.child(text(what(t)).font(type_::LABEL).color(p.faint)).child(list)
}

fn rows_tile(p: &Pal, key: &str, t: &Tile, c: El) -> El {
    if t.rows.is_empty() {
        return c.child(panels::faint(p, "Gösterilecek satır yok."));
    }
    let cell = |k: String, words: &str, head: bool| {
        el().key(k).grow(1.0).min_w(0.0).px(6.0).py(5.0).child(text(words.to_owned()).font(if head { TextStyle::new(12.0, 600.0) } else { type_::LABEL }).color(if head { p.muted } else { p.text }).truncate())
    };
    let mut head = row().key(format!("rows-head-{key}")).w_full().fill(shell::soft(p)).radius(8.0);
    for (i, name) in t.columns.iter().enumerate() {
        head = head.child(cell(format!("rows-h-{key}-{i}"), name, true));
    }
    let mut body = col().key(format!("rows-{key}")).w_full().child(head);
    for (r, line) in t.rows.iter().enumerate() {
        let mut one = row().key(format!("rows-row-{key}-{r}")).w_full().border_sides([0.0, 0.0, 1.0, 0.0], p.border_muted);
        for (i, v) in line.iter().enumerate() {
            one = one.child(cell(format!("rows-c-{key}-{r}-{i}"), &crate::tables::day(v), false));
        }
        body = body.child(one);
    }
    c.child(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_are_written_the_turkish_way() {
        assert_eq!(number(0.0), "0");
        assert_eq!(number(1234.5), "1.234,5");
        assert_eq!(number(1_234_567.0), "1.234.567");
        assert_eq!(number(-42.125), "-42,13");
        assert_eq!(number(3.0), "3");
        assert_eq!(number(0.004), "0");
    }

    #[test]
    fn bar_labels_read_as_days_and_months() {
        assert_eq!(bar_label("2026-12-10"), "10.12.2026");
        assert_eq!(bar_label("2026-12"), "12.2026");
        assert_eq!(bar_label("Fındık"), "Fındık");
        assert_eq!(bar_label(""), "(boş)");
    }
}

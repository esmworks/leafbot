//! Settings › Kullanım: what the bots spent over the last days, by day, bot and model, and the limits on spending.
//! The owner and the admins see the whole server and set the server's limits, its time zone and each person's
//! monthly limit; anyone else sees what their own turns spent and the limit they were given.

use protocol::{EditServerSettings, ServerSettings, SetLimits, Spend, UsageReport};
use rune::tok::type_;
use rune::{El, TextEdit, TextStyle, col, el, row, spacer, text};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

use crate::panels::{self, Loaded};
use crate::{Host, shell};

const RANGES: [u32; 3] = [7, 30, 90];
const CHART_H: f32 = 120.0;

/// The section's state, kept in the settings screen.
#[derive(Default)]
pub struct Usage {
    pub report: Option<UsageReport>,
    pub settings: Option<ServerSettings>,
    /// The days shown; 30 until another is picked.
    pub days: u32,
    pub monthly: TextEdit,
    pub daily: TextEdit,
    pub zone: TextEdit,
    /// The person whose monthly limit is being written, and what is written.
    pub person: Option<(String, TextEdit)>,
}

impl Usage {
    fn days(&self) -> u32 {
        if self.days == 0 { 30 } else { self.days }
    }
}

/// `$1.50`, as the server writes amounts.
pub fn dollars(usd: f64) -> String {
    format!("${usd:.2}")
}

/// A limit as written in a field: a comma or a dot before the cents, empty or 0 for none.
fn parse_limit(text: &str) -> Result<f64, String> {
    let t = text.trim().trim_start_matches('$').replace(',', ".");
    if t.is_empty() {
        return Ok(0.0);
    }
    t.parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0).ok_or_else(|| format!("\"{}\" bir tutar değil.", text.trim()))
}

fn limit_text(limit: Option<f64>) -> TextEdit {
    TextEdit::new(&limit.map(|v| format!("{v:.2}")).unwrap_or_default())
}

impl Host {
    pub(crate) fn load_usage(&self) {
        let api = self.api.clone();
        let days = self.settings.usage.days();
        self.job(async move { Ok(Loaded::Usage(api.usage(days, None).await?, api.server_settings().await?)) });
    }

    pub(crate) fn usage_loaded(&mut self, report: UsageReport, settings: ServerSettings) {
        let u = &mut self.settings.usage;
        u.monthly = limit_text(report.month.limit_usd);
        u.daily = limit_text(report.today.limit_usd);
        u.zone = TextEdit::new(&settings.timezone);
        u.report = Some(report);
        u.settings = Some(settings);
    }

    fn usage_days(&mut self, days: u32) {
        self.settings.usage.days = days;
        self.load_usage();
    }

    fn save_server_limits(&mut self) {
        let u = &self.settings.usage;
        let (monthly, daily) = match (parse_limit(&u.monthly.text), parse_limit(&u.daily.text)) {
            (Ok(m), Ok(d)) => (m, d),
            (Err(e), _) | (_, Err(e)) => {
                self.said = Some(e);
                return;
            }
        };
        let zone = u.zone.text.trim().to_owned();
        let edit = EditServerSettings { timezone: Some(zone), monthly_limit_usd: Some(monthly), daily_limit_usd: Some(daily) };
        let api = self.api.clone();
        let days = u.days();
        self.job(async move {
            api.edit_server_settings(&edit).await?;
            Ok(Loaded::Usage(api.usage(days, None).await?, api.server_settings().await?))
        });
        self.said = Some("Kaydedildi.".into());
    }

    fn save_person_limit(&mut self) {
        let Some((person, written)) = self.settings.usage.person.take() else { return };
        let monthly = match parse_limit(&written.text) {
            Ok(v) => v,
            Err(e) => {
                self.said = Some(e);
                self.settings.usage.person = Some((person, written));
                return;
            }
        };
        let api = self.api.clone();
        let days = self.settings.usage.days();
        self.job(async move {
            api.set_person_limits(&person, &SetLimits { monthly_limit_usd: Some(monthly), daily_limit_usd: None }).await?;
            Ok(Loaded::Usage(api.usage(days, None).await?, api.server_settings().await?))
        });
    }
}

pub fn section(s: &Host, p: &Pal) -> Vec<El> {
    let u = &s.settings.usage;
    let Some(r) = &u.report else {
        return vec![panels::faint(p, "Okunuyor…")];
    };
    let mut out = vec![ranges(p, u.days()), total(p, r), chart(p, r)];
    out.push(limits(s, p, r));
    if !r.bots.is_empty() {
        out.push(by_bot(s, p, r));
    }
    if !r.models.is_empty() {
        out.push(by_model(p, r));
    }
    if r.everyone && !r.people.is_empty() {
        out.push(people(s, p, r));
    }
    out
}

fn ranges(p: &Pal, days: u32) -> El {
    let mut r = row().key("usage-ranges").gap(6.0);
    for d in RANGES {
        let variant = if d == days { Variant::Neutral } else { Variant::Ghost };
        r = r.child(button(p, &format!("usage-range-{d}"), &format!("Son {d} gün"), variant, None, true).on_press(move |s: &mut Host| s.usage_days(d)));
    }
    r
}

fn total(p: &Pal, r: &UsageReport) -> El {
    let mut words = format!("{} iş", r.total.turns);
    if r.total.unpriced > 0 {
        words.push_str(&format!(" · {} tanesinin maliyeti bilinmiyor", r.total.unpriced));
    }
    let who = if r.everyone { "Bütün sunucu" } else { "Sizin için çalışan işler" };
    col()
        .key("usage-total")
        .w_full()
        .gap(4.0)
        .child(text(format!("{who} · son {} gün", r.days)).font(type_::LABEL).color(p.muted))
        .child(text(dollars(r.total.cost_usd)).font(TextStyle::new(28.0, 600.0)).color(p.text))
        .child(text(words).color(p.muted))
        .child(
            text("Tutarlar motorun bildirdiği maliyettir; bildirmediğinde models.dev fiyat listesinden hesaplanır. Claude aboneliğinde bu, API fiyatlarıyla yapılmış bir tahmindir; fatura değildir.")
                .font(type_::LABEL)
                .color(p.faint)
                .wrap(),
        )
}

/// One bar a day, as high as its cost against the costliest day; a day with turns but no cost shows a sliver.
fn chart(p: &Pal, r: &UsageReport) -> El {
    let max = r.daily.iter().map(|d| d.cost_usd).fold(0.0_f64, f64::max);
    let mut bars = row().key("usage-bars").w_full().h(CHART_H).gap(if r.daily.len() > 40 { 1.0 } else { 3.0 }).items_end();
    for d in &r.daily {
        let h = if max > 0.0 { (d.cost_usd / max) as f32 * CHART_H } else { 0.0 };
        let h = if d.turns > 0 { h.max(2.0) } else { h };
        bars = bars.child(
            el().key(format!("bar-{}", d.date))
                .grow(1.0)
                .h(h)
                .radius(3.0)
                .fill(if d.cost_usd > 0.0 { p.accent } else { p.layer3 })
                .label(format!("{}: {} · {} iş", d.date, dollars(d.cost_usd), d.turns)),
        );
    }
    let first = r.daily.first().map(|d| d.date.clone()).unwrap_or_default();
    let last = r.daily.last().map(|d| d.date.clone()).unwrap_or_default();
    col()
        .key("usage-chart")
        .w_full()
        .gap(6.0)
        .px(16.0)
        .py(16.0)
        .radius(16.0)
        .fill(p.layer1)
        .border(1.0, p.border)
        .child(text(format!("En yüksek gün: {}", dollars(max))).font(type_::LABEL).color(p.muted))
        .child(bars)
        .child(row().key("usage-chart-dates").w_full().child(text(first).font(type_::LABEL).color(p.faint)).child(spacer()).child(text(last).font(type_::LABEL).color(p.faint)))
}

/// What was spent against a limit, with a bar that turns amber at 80% and red at the limit.
fn spent_row(p: &Pal, key: &str, label: &str, spend: &Spend) -> El {
    let hint = match spend.limit_usd {
        Some(limit) => format!("{} sınırın {}'i harcandı", dollars(limit), dollars(spend.cost_usd)),
        None => format!("{} harcandı · sınır yok", dollars(spend.cost_usd)),
    };
    let mut c = col().key(key.to_owned()).w_full().px(16.0).py(12.0).gap(6.0).child(text(label.to_owned()).color(p.text)).child(text(hint).font(type_::LABEL).color(p.muted));
    if let Some(limit) = spend.limit_usd {
        let share = (spend.cost_usd / limit).clamp(0.0, 1.0) as f32;
        let tone = if share >= 1.0 { p.danger } else if share >= 0.8 { p.warning } else { p.accent };
        c = c.child(
            row().key("meter").w_full().h(6.0).radius(3.0).fill(p.layer3).child(el().key("meter-fill").h(6.0).radius(3.0).fill(tone).w_frac(share)),
        );
    }
    c
}

fn limits(s: &Host, p: &Pal, r: &UsageReport) -> El {
    let u = &s.settings.usage;
    let mut rows = vec![spent_row(p, "usage-month", "Bu ay", &r.month), spent_row(p, "usage-today", "Bugün", &r.today)];
    let hint = if r.everyone {
        "Sınıra ulaşılınca yeni işler başlamaz; süren iş biter. Ay ve gün, sunucunun saat diliminde gece yarısı başlar. Boş ya da 0 sınır yok demektir."
    } else {
        "Aylık sınırınızı sunucunun sahibi ya da bir yönetici belirler."
    };
    if r.everyone {
        let form = col()
            .key("usage-limit-form")
            .w_full()
            .px(16.0)
            .py(12.0)
            .gap(8.0)
            .child(
                row()
                    .key("usage-limit-fields")
                    .w_full()
                    .gap(8.0)
                    .child(el().key("usage-monthly").grow(1.0).child(panels::field(p, "usage-monthly", "Aylık sınır ($)", &u.monthly, false, |s| &mut s.settings.usage.monthly)))
                    .child(el().key("usage-daily").grow(1.0).child(panels::field(p, "usage-daily", "Günlük sınır ($)", &u.daily, false, |s| &mut s.settings.usage.daily))),
            )
            .child(panels::field(p, "usage-zone", "Saat dilimi (ör. Europe/Istanbul)", &u.zone, false, |s| &mut s.settings.usage.zone))
            .child(row().key("usage-limit-actions").w_full().child(spacer()).child(button(p, "usage-limit-save", "Kaydet", Variant::Submit, None, true).on_press(|s: &mut Host| s.save_server_limits())));
        rows.push(form);
    }
    card(p, "usage-limits", "Harcama sınırı", Some(hint), rows)
}

fn card(p: &Pal, key: &str, title: &str, hint: Option<&str>, rows: Vec<El>) -> El {
    let mut out = col().key(key.to_owned()).w_full().gap(6.0).child(text(title.to_owned()).font(TextStyle::new(14.0, 500.0)).color(p.text));
    if let Some(h) = hint {
        out = out.child(text(h.to_owned()).font(type_::LABEL).color(p.muted).wrap());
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

/// A row with a share bar under its name: how much of the whole it took.
fn share_row(p: &Pal, key: String, lead: Option<El>, name: String, detail: String, cost: f64, share: f32) -> El {
    row()
        .key(key)
        .w_full()
        .px(16.0)
        .py(10.0)
        .gap(12.0)
        .center_y()
        .children(lead)
        .child(
            col()
                .key("words")
                .grow(1.0)
                .min_w(0.0)
                .gap(4.0)
                .child(text(name).color(p.text).truncate())
                .child(text(detail).font(type_::LABEL).color(p.muted).truncate())
                .child(row().key("share").w_full().h(4.0).radius(2.0).fill(p.layer3).child(el().key("share-fill").h(4.0).radius(2.0).fill(p.accent).w_frac(share))),
        )
        .child(text(dollars(cost)).color(p.text))
}

fn share(cost: f64, total: f64) -> f32 {
    if total > 0.0 { (cost / total).clamp(0.0, 1.0) as f32 } else { 0.0 }
}

fn by_bot(s: &Host, p: &Pal, r: &UsageReport) -> El {
    let rows = r
        .bots
        .iter()
        .map(|b| {
            let bot = s.store.bots().iter().find(|x| x.id == b.bot);
            let name = bot.map(|x| x.name.clone()).unwrap_or_else(|| "Başkasının ya da silinmiş bot".into());
            let mut detail = format!("{} iş", b.turns);
            if b.unpriced > 0 {
                detail.push_str(&format!(" · {} maliyetsiz", b.unpriced));
            }
            share_row(p, format!("usage-bot-{}", b.bot), bot.map(|x| shell::avatar(x, 28.0)), name, detail, b.cost_usd, share(b.cost_usd, r.total.cost_usd))
        })
        .collect();
    card(p, "usage-bots", "Botlara göre", None, rows)
}

/// Tokens in thousands or millions.
fn tokens(n: u64) -> String {
    match n {
        n if n >= 1_000_000 => format!("{:.1} M", n as f64 / 1e6),
        n if n >= 1_000 => format!("{:.1} B", n as f64 / 1e3),
        n => n.to_string(),
    }
}

fn by_model(p: &Pal, r: &UsageReport) -> El {
    let rows = r
        .models
        .iter()
        .map(|m| {
            let t = &m.tokens;
            let mut detail = format!(
                "{} · {} iş · {} girdi, {} çıktı, {} önbellekten",
                m.engine,
                m.turns,
                tokens(t.input + t.cache_write),
                tokens(t.output),
                tokens(t.cache_read)
            );
            if m.unpriced > 0 {
                detail.push_str(" · fiyatı bilinmiyor");
            }
            share_row(p, format!("usage-model-{}-{}", m.engine, m.model), None, m.model.clone(), detail, m.cost_usd, share(m.cost_usd, r.total.cost_usd))
        })
        .collect();
    card(p, "usage-models", "Modellere göre", None, rows)
}

fn people(s: &Host, p: &Pal, r: &UsageReport) -> El {
    let editing = s.settings.usage.person.as_ref();
    let rows = r
        .people
        .iter()
        .map(|x| {
            let info = s.people.iter().find(|i| i.id == x.person);
            let name = info.map(|i| i.name.clone()).unwrap_or_else(|| "Biri".into());
            let owner = info.is_some_and(|i| i.role == protocol::account::Role::Owner);
            let hint = match (owner, x.monthly_limit_usd) {
                (true, _) => format!("Bu ay {} · sahibe sınır konmaz", dollars(x.month_usd)),
                (false, Some(l)) => format!("Bu ay {} · aylık sınır {}", dollars(x.month_usd), dollars(l)),
                (false, None) => format!("Bu ay {} · sınır yok", dollars(x.month_usd)),
            };
            let key = format!("usage-person-{}", x.person);
            let words = col().key("words").grow(1.0).min_w(0.0).gap(2.0).child(text(name).color(p.text).truncate()).child(text(hint).font(type_::LABEL).color(p.muted).truncate());
            let mut line = row().key(key.clone()).w_full().px(16.0).py(10.0).gap(12.0).center_y().child(words);
            match editing {
                Some((id, written)) if id == &x.person => {
                    line = line
                        .child(el().key("person-limit").w(140.0).child(panels::field(p, "person-limit", "Aylık sınır ($)", written, false, |s| {
                            &mut s.settings.usage.person.as_mut().expect("open while edited").1
                        })))
                        .child(button(p, "person-limit-save", "Kaydet", Variant::Submit, None, true).on_press(|s: &mut Host| s.save_person_limit()))
                        .child(button(p, "person-limit-cancel", "Vazgeç", Variant::Ghost, None, true).on_press(|s: &mut Host| s.settings.usage.person = None));
                }
                _ if !owner => {
                    let (id, limit) = (x.person.clone(), x.monthly_limit_usd);
                    line = line.child(
                        button(p, &format!("{key}-edit"), "Sınır", Variant::Neutral, None, true)
                            .on_press(move |s: &mut Host| s.settings.usage.person = Some((id.clone(), limit_text(limit)))),
                    );
                }
                _ => {}
            }
            line
        })
        .collect();
    card(p, "usage-people", "Kişilere göre (bu ay)", Some("Bir kişinin sohbetlerindeki bütün işler ona sayılır; rutinler ve başka botların istekleri de."), rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_limit_is_read_with_a_comma_or_a_dot_and_empty_is_none() {
        assert_eq!(parse_limit("12,50"), Ok(12.5));
        assert_eq!(parse_limit(" $3.2 "), Ok(3.2));
        assert_eq!(parse_limit(""), Ok(0.0));
        assert!(parse_limit("-1").is_err());
        assert!(parse_limit("on").is_err());
        assert_eq!(tokens(1_234_567), "1.2 M");
        assert_eq!(tokens(4_200), "4.2 B");
    }
}

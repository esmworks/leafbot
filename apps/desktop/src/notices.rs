//! Settings › Bildirimler: the phones that get the person's notices, how much each gets, and the bots whose answers
//! are muted. Phones are added from the phone itself; here they are tuned and removed.

use crate::panels::{self, Loaded};
use crate::settings::{card, empty, item};
use crate::ui::{Ask, YesFor};
use crate::Host;
use protocol::PushLevel;
use rune::El;
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

pub fn section(s: &Host, p: &Pal) -> Vec<El> {
    let Some(push) = &s.settings.push else { return vec![panels::faint(p, "Okunuyor…")] };
    let mut out = Vec::new();
    if !push.available {
        let why = push.reason.clone().unwrap_or_else(|| "Sunucu şu an bildirim gönderemiyor.".into());
        out.push(card(p, "push-off", Some("Bildirimler kapalı"), Some(why), vec![]));
    }
    let mut phones: Vec<El> = push
        .devices
        .iter()
        .map(|d| {
            let choice = |key: String, label: &str, level: PushLevel| {
                let id = d.id.clone();
                let on = d.level == level;
                button(p, &key, label, if on { Variant::Neutral } else { Variant::Ghost }, None, true)
                    .on_press(move |s: &mut Host| s.set_push_level(id.clone(), level))
            };
            let (id, name) = (d.id.clone(), d.name.clone().unwrap_or_else(|| "Telefon".into()));
            item(
                p,
                &format!("phone-{}", d.id),
                None,
                name.clone(),
                Some(format!("Eklendi: {}", crate::shell::day_label(d.created_at, s.now_ms))),
                vec![
                    choice(format!("phone-all-{}", d.id), "Hepsi", PushLevel::All),
                    choice(format!("phone-needs-{}", d.id), "Beni bekleyenler", PushLevel::NeedsYou),
                    choice(format!("phone-off-{}", d.id), "Kapalı", PushLevel::Off),
                    button(p, &format!("phone-del-{}", d.id), "Kaldır", Variant::GhostMuted, None, true).on_press(move |s: &mut Host| {
                        s.asking = Some(Ask::Yes {
                            title: "Telefonu kaldır".into(),
                            words: format!("“{name}” artık bildirim almasın mı? Telefonda bildirimleri yeniden açınca geri gelir."),
                            yes: "Kaldır",
                            then: YesFor::RemovePhone(id.clone()),
                        });
                    }),
                ],
            )
        })
        .collect();
    if phones.is_empty() {
        phones.push(empty(p, "phones-none", "Bildirim alan telefon yok. iPhone uygulamasında bildirimlere izin verince burada görünür."));
    }
    let test = button(p, "push-test", "Deneme bildirimi gönder", Variant::Neutral, None, push.available && !push.devices.is_empty())
        .on_press(|s: &mut Host| s.push_test());
    phones.push(item(p, "push-test-row", None, "Deneme", Some("Telefonlarına bir deneme bildirimi gider.".into()), vec![test]));
    out.push(card(
        p,
        "phones",
        Some("Telefonlar"),
        Some(
            "Bildirimin metni telefonun bu sunucu için ürettiği anahtarla mühürlenir; onu Apple'a taşıyan aktarıcı okuyamaz. \
             “Beni bekleyenler” yalnız sorular ve yarıda kalan işler içindir."
                .into(),
        ),
        phones,
    ));
    let mut muted: Vec<El> = push
        .mutes
        .iter()
        .map(|m| {
            let name = s.store.bots().iter().find(|b| b.id == m.bot).map(|b| b.name.clone()).unwrap_or_else(|| m.bot.clone());
            let bot = m.bot.clone();
            let hint = m.until.map(|u| format!("{} kadar", crate::shell::day_label(u, s.now_ms))).unwrap_or_else(|| "Sen açana kadar".into());
            item(
                p,
                &format!("mute-{}", m.bot),
                None,
                name,
                Some(hint),
                vec![button(p, &format!("unmute-{}", m.bot), "Sesini aç", Variant::Ghost, None, true).on_press(move |s: &mut Host| s.set_mute(bot.clone(), false))],
            )
        })
        .collect();
    if muted.is_empty() {
        muted.push(empty(p, "mutes-none", "Sessize alınan bot yok. Kenar çubuğunda botun menüsünden sessize alabilirsin."));
    }
    out.push(card(p, "mutes", Some("Sessize alınan botlar"), Some("Bu botların cevapları bildirim göndermez; soruları yine gelir.".into()), muted));
    out
}

impl Host {
    pub(crate) fn load_push(&self) {
        let api = self.api.clone();
        self.job(async move { Ok(Loaded::Push(api.push().await?)) });
    }

    /// Whether a bot's answers are muted, as last read.
    pub(crate) fn is_muted(&self, bot: &str) -> bool {
        self.settings.push.as_ref().is_some_and(|p| p.mutes.iter().any(|m| m.bot == bot))
    }

    fn set_push_level(&self, device: String, level: PushLevel) {
        let api = self.api.clone();
        self.job(async move {
            api.set_push_level(&device, level).await?;
            Ok(Loaded::Push(api.push().await?))
        });
    }

    pub(crate) fn remove_phone(&self, device: String) {
        let api = self.api.clone();
        self.job(async move {
            api.remove_push_device(&device).await?;
            Ok(Loaded::Push(api.push().await?))
        });
    }

    pub(crate) fn set_mute(&self, bot: String, mute: bool) {
        let api = self.api.clone();
        self.job(async move {
            if mute { api.mute_bot(&bot, None).await? } else { api.unmute_bot(&bot).await? }
            Ok(Loaded::Push(api.push().await?))
        });
    }

    fn push_test(&self) {
        let api = self.api.clone();
        self.job(async move {
            let sent = api.push_test().await?;
            Ok(Loaded::Said(match sent {
                0 => "Deneme bildirimi hiçbir telefona gitmedi.".into(),
                1 => "Deneme bildirimi gönderildi.".into(),
                n => format!("Deneme bildirimi {n} telefona gönderildi."),
            }))
        });
    }
}

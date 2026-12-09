//! Settings › Kasa's switch for encrypting the server's database file. The server applies it at its next start,
//! so the card says when the file is not yet as the switch says.

use crate::Host;
use crate::panels::Loaded;
use crate::shell;
use crate::text::t;
use rune::tok::type_;
use rune::{El, TextStyle, col, row, text};
use session_view::palette::Pal;

pub fn view(s: &Host, p: &Pal) -> Vec<El> {
    let Some(state) = s.settings.connect.seal else { return vec![] };
    let mut words = col()
        .key("words")
        .grow(1.0)
        .min_w(0.0)
        .gap(6.0)
        .child(text(t!("seal_title").to_owned()).font(TextStyle::new(14.0, 500.0)).color(p.text))
        .child(text(t!("seal_hint").to_owned()).font(type_::LABEL).color(p.muted).wrap());
    if state.on != state.encrypted {
        let when = if state.on { t!("seal_on_next") } else { t!("seal_off_next") };
        words = words.child(text(when.to_owned()).font(type_::LABEL).color(p.text).wrap());
    }
    let on = state.on;
    vec![
        row()
            .key("seal")
            .role("button")
            .label(t!("seal_title").to_owned())
            .w_full()
            .px(16.0)
            .py(12.0)
            .gap(16.0)
            .radius(16.0)
            .center_y()
            .fill(shell::soft(p))
            .child(words)
            .child(shell::switch(p, "seal-switch", on))
            .on_press(move |s: &mut Host| s.set_database_encryption(!on)),
    ]
}

impl Host {
    pub(crate) fn load_database_encryption(&self) {
        let api = self.api.clone();
        self.job(async move { Ok(Loaded::DatabaseEncryption(api.database_encryption().await?)) });
    }

    fn set_database_encryption(&self, on: bool) {
        let api = self.api.clone();
        self.job(async move { Ok(Loaded::DatabaseEncryption(api.set_database_encryption(on).await?)) });
    }
}

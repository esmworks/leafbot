//! The faces a bot can be given: one little clay figure in many colours and outfits, each a 256-pixel PNG with a
//! clear background kept in the app and decoded the first time it is drawn. A bot's avatar names one as
//! `object:<id>`, as it names a drawn face, so servers take it as they are. The drawn faces are still drawn for a
//! bot that has one from before, but only these can be picked.

use std::cell::RefCell;
use std::collections::HashMap;

use rune::Pixels;

/// Each figure's id, its picture, and its own colour a little deepened, which its bot takes for what is coloured
/// after it (the person's bubble in its chat), dark enough for white words.
const FILES: &[(&str, &[u8], &str)] = &[
    ("mascot-bell", include_bytes!("../../../assets/mascots/mascot-bell.png"), "#d5b752"),
    ("mascot-drop", include_bytes!("../../../assets/mascots/mascot-drop.png"), "#28bce3"),
    ("mascot-bolt-tie", include_bytes!("../../../assets/mascots/mascot-bolt-tie.png"), "#447eb5"),
    ("mascot-bowtie", include_bytes!("../../../assets/mascots/mascot-bowtie.png"), "#ea832d"),
    ("mascot-ball", include_bytes!("../../../assets/mascots/mascot-ball.png"), "#e7b82a"),
    ("mascot-camera", include_bytes!("../../../assets/mascots/mascot-camera.png"), "#da2798"),
    ("mascot-clipboard", include_bytes!("../../../assets/mascots/mascot-clipboard.png"), "#d08858"),
    ("mascot-ring", include_bytes!("../../../assets/mascots/mascot-ring.png"), "#d92423"),
    ("mascot-daisy", include_bytes!("../../../assets/mascots/mascot-daisy.png"), "#d07a92"),
    ("mascot-forest", include_bytes!("../../../assets/mascots/mascot-forest.png"), "#419663"),
    ("mascot-green-gear", include_bytes!("../../../assets/mascots/mascot-green-gear.png"), "#9cc63e"),
    ("mascot-headphones", include_bytes!("../../../assets/mascots/mascot-headphones.png"), "#e64a42"),
    ("mascot-jacket", include_bytes!("../../../assets/mascots/mascot-jacket.png"), "#a88f68"),
    ("mascot-lilac", include_bytes!("../../../assets/mascots/mascot-lilac.png"), "#9a6eb9"),
    ("mascot-mint", include_bytes!("../../../assets/mascots/mascot-mint.png"), "#6eb993"),
    ("mascot-monocle", include_bytes!("../../../assets/mascots/mascot-monocle.png"), "#cb6a3c"),
    ("mascot-moon", include_bytes!("../../../assets/mascots/mascot-moon.png"), "#6eb9a9"),
    ("mascot-note", include_bytes!("../../../assets/mascots/mascot-note.png"), "#764691"),
    ("mascot-peach", include_bytes!("../../../assets/mascots/mascot-peach.png"), "#da954e"),
    ("mascot-pink", include_bytes!("../../../assets/mascots/mascot-pink.png"), "#cf7a8c"),
    ("mascot-plane", include_bytes!("../../../assets/mascots/mascot-plane.png"), "#e19047"),
    ("mascot-planet", include_bytes!("../../../assets/mascots/mascot-planet.png"), "#2971c8"),
    ("mascot-compass", include_bytes!("../../../assets/mascots/mascot-compass.png"), "#e25646"),
    ("mascot-red-glasses", include_bytes!("../../../assets/mascots/mascot-red-glasses.png"), "#d72523"),
    ("mascot-snow", include_bytes!("../../../assets/mascots/mascot-snow.png"), "#6e9cb9"),
    ("mascot-sunglasses", include_bytes!("../../../assets/mascots/mascot-sunglasses.png"), "#6db9b7"),
    ("mascot-wrench", include_bytes!("../../../assets/mascots/mascot-wrench.png"), "#9b623b"),
    ("mascot-yellow-tie", include_bytes!("../../../assets/mascots/mascot-yellow-tie.png"), "#e3b72e"),
];

/// Figures that were offered for a while and are no longer: a bot that has one is drawn as the nearest that is left.
const GONE: &[(&str, &str)] = &[
    ("mascot-yellow", "mascot-yellow-tie"),
    ("mascot-bolt", "mascot-bolt-tie"),
    ("mascot-peach-sprout", "mascot-peach"),
    ("mascot-teal", "mascot-moon"),
    ("mascot-blue", "mascot-drop"),
    ("mascot-bulb", "mascot-ball"),
    ("mascot-red-gear", "mascot-ring"),
];

fn found(id: &str) -> Option<&'static (&'static str, &'static [u8], &'static str)> {
    let id = GONE.iter().find(|(gone, _)| *gone == id).map_or(id, |(_, now)| now);
    FILES.iter().find(|(k, ..)| *k == id)
}

/// The pictured faces, in the order the picker shows them.
pub fn ids() -> impl Iterator<Item = &'static str> {
    FILES.iter().map(|(id, ..)| *id)
}

pub fn is_one(id: &str) -> bool {
    found(id).is_some()
}

/// The colour of figure `id`, `#rrggbb`; none when it is not a figure.
pub fn color(id: &str) -> Option<&'static str> {
    found(id).map(|(.., c)| *c)
}

/// The picture of face `id`, decoded once; none when it is not a pictured face.
pub fn picture(id: &str) -> Option<Pixels> {
    thread_local! {
        static DECODED: RefCell<HashMap<&'static str, Option<Pixels>>> = RefCell::new(HashMap::new());
    }
    let (key, bytes, _) = found(id)?;
    DECODED.with(|d| d.borrow_mut().entry(key).or_insert_with(|| crate::logos::decode(bytes)).clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_picture_decodes_square() {
        for (id, bytes, color) in FILES {
            assert!(rune::color::hex(color).is_some(), "{id}");
            assert!(picture(id).is_some(), "{id} does not decode");
            let info = png::Decoder::new(std::io::Cursor::new(*bytes)).read_info().expect("a PNG").info().clone();
            assert_eq!((info.width, info.height), (256, 256), "{id}");
        }
        assert!(picture("leaf").is_none());
        for (gone, now) in GONE {
            assert!(!ids().any(|id| id == *gone) && ids().any(|id| id == *now), "{gone}");
            assert_eq!(color(gone), color(now));
        }
        assert!(is_one("mascot-mint") && !is_one("circle"));
    }
}

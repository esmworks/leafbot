//! The faces a bot can be given: one little clay figure in many colours and outfits, each a 256-pixel PNG with a
//! clear background kept in the app and decoded the first time it is drawn. A bot's avatar names one as
//! `object:<id>`, as it names a drawn face, so servers take it as they are. The drawn faces are still drawn for a
//! bot that has one from before, but only these can be picked.

use std::cell::RefCell;
use std::collections::HashMap;

use rune::Pixels;

const FILES: &[(&str, &[u8])] = &[
    ("mascot-mint", include_bytes!("../../../assets/mascots/mascot-mint.png")),
    ("mascot-yellow", include_bytes!("../../../assets/mascots/mascot-yellow.png")),
    ("mascot-peach", include_bytes!("../../../assets/mascots/mascot-peach.png")),
    ("mascot-lilac", include_bytes!("../../../assets/mascots/mascot-lilac.png")),
    ("mascot-pink", include_bytes!("../../../assets/mascots/mascot-pink.png")),
    ("mascot-blue", include_bytes!("../../../assets/mascots/mascot-blue.png")),
    ("mascot-teal", include_bytes!("../../../assets/mascots/mascot-teal.png")),
    ("mascot-bolt", include_bytes!("../../../assets/mascots/mascot-bolt.png")),
    ("mascot-daisy", include_bytes!("../../../assets/mascots/mascot-daisy.png")),
    ("mascot-peach-sprout", include_bytes!("../../../assets/mascots/mascot-peach-sprout.png")),
    ("mascot-green-gear", include_bytes!("../../../assets/mascots/mascot-green-gear.png")),
    ("mascot-red-gear", include_bytes!("../../../assets/mascots/mascot-red-gear.png")),
    ("mascot-red-glasses", include_bytes!("../../../assets/mascots/mascot-red-glasses.png")),
    ("mascot-sunglasses", include_bytes!("../../../assets/mascots/mascot-sunglasses.png")),
    ("mascot-headphones", include_bytes!("../../../assets/mascots/mascot-headphones.png")),
    ("mascot-bowtie", include_bytes!("../../../assets/mascots/mascot-bowtie.png")),
    ("mascot-yellow-tie", include_bytes!("../../../assets/mascots/mascot-yellow-tie.png")),
    ("mascot-bolt-tie", include_bytes!("../../../assets/mascots/mascot-bolt-tie.png")),
    ("mascot-clipboard", include_bytes!("../../../assets/mascots/mascot-clipboard.png")),
];

/// The pictured faces, in the order the picker shows them.
pub fn ids() -> impl Iterator<Item = &'static str> {
    FILES.iter().map(|(id, _)| *id)
}

pub fn is_one(id: &str) -> bool {
    FILES.iter().any(|(k, _)| *k == id)
}

/// The picture of face `id`, decoded once; none when it is not a pictured face.
pub fn picture(id: &str) -> Option<Pixels> {
    thread_local! {
        static DECODED: RefCell<HashMap<&'static str, Option<Pixels>>> = RefCell::new(HashMap::new());
    }
    let (key, bytes) = FILES.iter().find(|(k, _)| *k == id)?;
    DECODED.with(|d| d.borrow_mut().entry(key).or_insert_with(|| crate::logos::decode(bytes)).clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_picture_decodes_square() {
        for (id, bytes) in FILES {
            assert!(picture(id).is_some(), "{id} does not decode");
            let info = png::Decoder::new(std::io::Cursor::new(*bytes)).read_info().expect("a PNG").info().clone();
            assert_eq!((info.width, info.height), (256, 256), "{id}");
        }
        assert!(picture("leaf").is_none());
        assert!(is_one("mascot-mint") && !is_one("circle"));
    }
}

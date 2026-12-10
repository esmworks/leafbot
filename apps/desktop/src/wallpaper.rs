//! A picture of the person's own behind the sidebar and the chat, kept on this computer like the other look choices:
//! a laptop and a wide monitor want different pictures. The chat lets it through, under a veil of the theme's own
//! background that keeps the words over it readable; the sidebar and the bot's panel frost it. Everything that floats
//! (menus, dialogs, the cards in the chat) keeps its own fill.
//!
//! The chosen file is kept as a JPEG no larger than [`LONG_EDGE`] next to the saved choices: a phone photo is often
//! ten megabytes or more, and drawing it again also drops what the camera wrote into it (the place it was taken,
//! among others). It is read and decoded off the window's thread, and the window draws it once it is there.

use crate::Host;
use crate::panels::Loaded;
use crate::text::t;
use rune::{Color, El, Pixels, Tx, el};
use session_view::palette::Pal;
use std::path::{Path, PathBuf};

/// The longest side the picture is kept at: sharp on a large screen, small enough to load at once.
pub const LONG_EDGE: u32 = 2560;
/// A larger file is not a photo that turns into a picture quickly.
pub const MAX_FILE_BYTES: u64 = 40 * 1024 * 1024;
/// How much of the theme's background lies over the picture, in percent, as the settings offer it.
pub const DIMS: [u8; 7] = [0, 15, 30, 45, 60, 75, 85];
pub const DIM_DEFAULT: u8 = 45;
/// The files the picker offers.
const KINDS: [&str; 5] = ["jpg", "jpeg", "png", "webp", "bmp"];

/// The picture as the window shows it.
pub struct Wallpaper {
    /// A picture is chosen; it shows once `pixels` holds it.
    pub on: bool,
    /// A picture is being read or saved.
    pub busy: bool,
    pixels: Pixels,
}

impl Wallpaper {
    /// The picture saved on this computer, read on a thread of its own so the window opens without waiting for it.
    pub fn load() -> Self {
        let pixels = Pixels::new();
        let file = file();
        let on = file.is_file();
        if on {
            let into = pixels.clone();
            std::thread::spawn(move || {
                if let Ok((w, h, rgba)) = read(&file) {
                    into.set(w, h, rgba);
                }
            });
        }
        Self { on, busy: false, pixels }
    }
}

/// Next to the saved choices, so a scripted run with its own choices file keeps its own picture too.
fn file() -> PathBuf {
    crate::prefs::file().with_file_name("wallpaper.jpg")
}

/// Why a chosen file is not taken.
#[derive(Debug)]
enum Refused {
    TooLarge,
    Unreadable,
    Unsaved(String),
}

fn read(path: &Path) -> Result<(u32, u32, Vec<u8>), Refused> {
    let picture = decode(path)?;
    let rgba = picture.into_rgba8();
    Ok((rgba.width(), rgba.height(), rgba.into_raw()))
}

/// Reads a picture the way it is meant to be seen: a phone keeps its photos as the sensor took them and says in
/// the file which way is up, which decoding alone leaves out.
fn decode(path: &Path) -> Result<image::DynamicImage, Refused> {
    use image::ImageDecoder;
    let mut decoder = image::ImageReader::open(path)
        .and_then(|r| r.with_guessed_format())
        .map_err(|_| Refused::Unreadable)?
        .into_decoder()
        .map_err(|_| Refused::Unreadable)?;
    let orientation = decoder.orientation().unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut picture = image::DynamicImage::from_decoder(decoder).map_err(|_| Refused::Unreadable)?;
    picture.apply_orientation(orientation);
    Ok(picture)
}

/// The size a picture of `width` × `height` is kept at: its own, or scaled down to `long_edge`.
fn fit_size(width: u32, height: u32, long_edge: u32) -> (u32, u32) {
    let scale = (long_edge as f64 / width.max(height).max(1) as f64).min(1.0);
    (((width as f64 * scale).round() as u32).max(1), ((height as f64 * scale).round() as u32).max(1))
}

/// Takes the file at `from` as the picture: shrunk, saved as JPEG in place of the one before, and its pixels.
fn take(from: &Path, to: &Path) -> Result<(u32, u32, Vec<u8>), Refused> {
    if std::fs::metadata(from).map_err(|_| Refused::Unreadable)?.len() > MAX_FILE_BYTES {
        return Err(Refused::TooLarge);
    }
    let picture = decode(from)?;
    let (w, h) = fit_size(picture.width(), picture.height(), LONG_EDGE);
    let picture = if (w, h) == (picture.width(), picture.height()) {
        picture
    } else {
        picture.resize_exact(w, h, image::imageops::FilterType::Triangle)
    };
    let rgb = picture.to_rgb8();
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 86).encode_image(&rgb).map_err(|e| Refused::Unsaved(e.to_string()))?;
    if let Some(dir) = to.parent() {
        std::fs::create_dir_all(dir).map_err(|e| Refused::Unsaved(e.to_string()))?;
    }
    // Written beside and moved over, so a failed write never leaves half a picture to read at the next start.
    let part = to.with_extension("jpg.part");
    std::fs::write(&part, &jpeg).and_then(|_| std::fs::rename(&part, to)).map_err(|e| Refused::Unsaved(e.to_string()))?;
    let rgba = picture.into_rgba8();
    Ok((rgba.width(), rgba.height(), rgba.into_raw()))
}

impl Host {
    /// Asks for a picture and takes it.
    pub(crate) fn choose_wallpaper(&mut self, tx: &mut Tx) {
        let options = rune::FileDialogOptions::new().filter(t!("general_wallpaper"), &KINDS);
        tx.open_file(options, |s: &mut Host, picked: rune::FileDialogResult, _: &mut Tx| {
            if let Ok(Some(path)) = picked {
                s.take_wallpaper(path);
            }
        });
    }

    fn take_wallpaper(&mut self, from: PathBuf) {
        self.wallpaper.busy = true;
        let pixels = self.wallpaper.pixels.clone();
        self.job(async move {
            let taken = tokio::task::spawn_blocking(move || take(&from, &file())).await?;
            Ok(match taken {
                Ok((w, h, rgba)) => {
                    pixels.set(w, h, rgba);
                    Loaded::Wallpaper(true)
                }
                Err(Refused::TooLarge) => Loaded::WallpaperRefused(t!("general_wallpaper_too_large").into()),
                Err(Refused::Unreadable) => Loaded::WallpaperRefused(t!("general_wallpaper_unreadable").into()),
                Err(Refused::Unsaved(why)) => Loaded::WallpaperRefused(t!("general_wallpaper_unsaved", error = why)),
            })
        });
    }

    pub(crate) fn remove_wallpaper(&mut self) {
        match std::fs::remove_file(file()) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => {
                self.say(t!("general_wallpaper_unsaved", error = e), None);
                return;
            }
        }
        self.wallpaper.on = false;
        self.wallpaper.pixels.set_shared(0, 0, std::sync::Arc::from(Vec::new()));
    }

    pub(crate) fn wallpaper_taken(&mut self, on: bool) {
        self.wallpaper.busy = false;
        self.wallpaper.on = on;
    }

    pub(crate) fn wallpaper_refused(&mut self, why: String) {
        self.wallpaper.busy = false;
        self.say(why, None);
    }
}

/// The picture under a veil of the theme's background, behind the whole window; none while no picture is chosen.
pub fn backdrop(s: &Host, p: &Pal) -> Option<El> {
    let w = &s.wallpaper;
    w.on.then(|| {
        el().key("wallpaper")
            .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
            .pixels_fit(&w.pixels, rune::SurfaceFit::Fill)
            .child(el().key("wallpaper-veil").w_full().h_full().fill(p.bg_base.alpha(f32::from(s.prefs.wallpaper_dim) / 100.0)))
    })
}

/// The chat's own fill: clear over a picture, which shows through it.
/// `top` laid over `base` as one opaque colour: a tint that keeps its look over the theme's background without
/// letting the picture through.
pub fn over(top: Color, base: Color) -> Color {
    let a = top.a;
    Color { r: top.r * a + base.r * (1.0 - a), g: top.g * a + base.g * (1.0 - a), b: top.b * a + base.b * (1.0 - a), a: 1.0 }
}

pub fn stage_fill(s: &Host, p: &Pal) -> Color {
    if s.wallpaper.on { Color::TRANSPARENT } else { p.bg_base }
}

/// A side pane over the picture, the sidebar or the bot's panel: frosted glass, or thinner and sharp with blur off;
/// its own solid fill without a picture.
pub fn pane(s: &Host, pane: El, fill: Color) -> El {
    if !s.wallpaper.on {
        return pane.fill(fill);
    }
    if s.prefs.wallpaper_blur { pane.fill(fill.alpha(0.55)).backdrop_blur(16.0) } else { pane.fill(fill.alpha(0.4)) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_large_picture_is_kept_at_the_long_edge_and_a_small_one_as_it_is() {
        assert_eq!(fit_size(5120, 2880, LONG_EDGE), (2560, 1440));
        assert_eq!(fit_size(3000, 4000, LONG_EDGE), (1920, 2560));
        assert_eq!(fit_size(800, 600, LONG_EDGE), (800, 600));
    }

    #[test]
    fn a_file_that_is_no_picture_is_refused_and_a_picture_is_kept_as_jpeg() {
        let dir = std::env::temp_dir().join(format!("wallpaper-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let junk = dir.join("junk.png");
        std::fs::write(&junk, b"not a picture").unwrap();
        assert!(matches!(take(&junk, &dir.join("out.jpg")), Err(Refused::Unreadable)));

        let png = dir.join("wide.png");
        image::RgbaImage::from_pixel(3000, 100, image::Rgba([10, 200, 30, 255])).save(&png).unwrap();
        let out = dir.join("out.jpg");
        let (w, h, rgba) = take(&png, &out).unwrap();
        assert_eq!((w, h), (2560, 85));
        assert_eq!(rgba.len(), (w * h * 4) as usize);
        assert_eq!(read(&out).unwrap().0, 2560);
        std::fs::remove_dir_all(&dir).ok();
    }
}

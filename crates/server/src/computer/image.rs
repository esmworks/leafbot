//! The desktop image the bots' computers are made from. Its files are part of the server (`computer-image/`), so a
//! server with Docker needs nothing downloaded from us: the first computer builds the image, in the background, and
//! later ones start from it at once. Its tag is a hash of its files, so a server whose image files changed builds the
//! new one and every computer is made again from it, keeping its files.

use super::{Run, brief};
use anyhow::bail;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex as StdMutex};
use std::time::{Duration, Instant};
use tokio::sync::watch;

/// Every file of the image, by its path under `computer-image/`.
macro_rules! files {
    ($($path:literal),* $(,)?) => {
        &[$(($path, include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/computer-image/", $path)) as &[u8])),*]
    };
}

const FILES: &[(&str, &[u8])] = files![
    "Dockerfile",
    "rootfs/etc/opt/chrome/policies/managed/openrustbot.json",
    "rootfs/etc/xdg/mimeapps.list",
    "rootfs/etc/xdg/xfce4/helpers.rc",
    "rootfs/etc/xdg/xfce4/panel/launcher-12/1.desktop",
    "rootfs/etc/xdg/xfce4/panel/launcher-13/2.desktop",
    "rootfs/etc/xdg/xfce4/panel/launcher-14/3.desktop",
    "rootfs/etc/xdg/xfce4/panel/launcher-15/4.desktop",
    "rootfs/etc/xdg/xfce4/panel/launcher-16/5.desktop",
    "rootfs/etc/xdg/xfce4/panel/launcher-17/6.desktop",
    "rootfs/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xfce4-desktop.xml",
    "rootfs/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xfce4-panel.xml",
    "rootfs/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xfwm4.xml",
    "rootfs/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xsettings.xml",
    "rootfs/opt/orb/keys/manifest.json",
    "rootfs/opt/orb/keys/worker.js",
    "rootfs/opt/orb/pack-extensions.sh",
    "rootfs/usr/local/bin/orb-browser",
    "rootfs/usr/local/bin/orb-chrome-prep",
    "rootfs/usr/local/bin/orb-job",
    "rootfs/usr/local/bin/orb-key-host",
    "rootfs/usr/local/bin/orb-pipe",
    "rootfs/usr/local/bin/orb-session",
    "rootfs/usr/local/bin/orb-shot",
    "rootfs/usr/share/applications/orb-browser.desktop",
    "rootfs/usr/share/xfce4/helpers/orb-browser.desktop",
];

/// The image's name, without its tag.
const NAME: &str = "openrustbot-computer";
/// The label the image carries; an image of the owner's choosing that carries it too is taken to have the desktop.
pub const DESKTOP_LABEL: &str = "openrustbot.desktop";
/// Building downloads the desktop, the browser and an office suite: minutes on a fast line.
const BUILD: Duration = Duration::from_secs(45 * 60);
/// A build that failed is tried again only after this long, so a broken line is not hammered.
const RETRY: Duration = Duration::from_secs(60);

/// `openrustbot-computer:<hash of the files>`.
pub static TAG: LazyLock<String> = LazyLock::new(|| {
    let mut hash = Sha256::new();
    for (path, bytes) in FILES {
        hash.update(path.as_bytes());
        hash.update([0]);
        hash.update((bytes.len() as u64).to_le_bytes());
        hash.update(bytes);
    }
    let hex: String = hash.finalize().iter().take(6).map(|b| format!("{b:02x}")).collect();
    format!("{NAME}:{hex}")
});

/// Where the build is.
#[derive(Clone, Debug, PartialEq)]
enum Build {
    Unknown,
    Present,
    Building,
    Failed(String, Instant),
}

/// The server's one build of the image, shared by every computer that waits for it.
pub struct Image {
    state: watch::Sender<Build>,
    started: StdMutex<()>,
}

impl Default for Image {
    fn default() -> Self {
        Image { state: watch::Sender::new(Build::Unknown), started: StdMutex::new(()) }
    }
}

impl Image {
    /// The image is being built now.
    pub fn building(&self) -> bool {
        *self.state.borrow() == Build::Building
    }

    /// Makes sure the image is there, building it in the background when it is not. Waits for a build at most
    /// `wait` (none: as long as it takes); a build still going on then goes on, and the caller is told to come back.
    pub async fn ready(&self, bin: &Path, wait: Option<Duration>) -> anyhow::Result<()> {
        if self.begin(bin).await {
            return Ok(());
        }
        let mut seen = self.state.subscribe();
        let done = async {
            loop {
                match &*seen.borrow_and_update() {
                    Build::Present => return Ok(()),
                    Build::Failed(why, _) => bail!("The computer's image could not be built: {why}"),
                    Build::Building | Build::Unknown => {}
                }
                if seen.changed().await.is_err() {
                    bail!("The server is stopping.");
                }
            }
        };
        match wait {
            None => done.await,
            Some(limit) => match tokio::time::timeout(limit, done).await {
                Ok(r) => r,
                Err(_) => bail!(
                    "The computer is being set up for the first time on this server (its desktop, browser and office \
                     programs are being downloaded); this takes a few minutes. Try again shortly."
                ),
            },
        }
    }

    /// Whether the image is there; when it is not, a build is started (unless one runs) and false is returned.
    pub async fn begin(&self, bin: &Path) -> bool {
        if *self.state.borrow() == Build::Present {
            return true;
        }
        if !self.building() && present(bin).await {
            self.state.send_replace(Build::Present);
            return true;
        }
        self.start(bin);
        false
    }

    /// Starts a build unless one runs or one failed a moment ago.
    fn start(&self, bin: &Path) {
        let _one = self.started.lock().unwrap();
        match &*self.state.borrow() {
            Build::Building | Build::Present => return,
            Build::Failed(_, at) if at.elapsed() < RETRY => return,
            _ => {}
        }
        self.state.send_replace(Build::Building);
        let (bin, state) = (bin.to_owned(), self.state.clone());
        tokio::spawn(async move {
            let done = match build(&bin).await {
                Ok(()) => Build::Present,
                Err(e) => {
                    tracing::warn!("the computer image could not be built: {e:#}");
                    Build::Failed(format!("{e:#}"), Instant::now())
                }
            };
            state.send_replace(done);
        });
    }
}

async fn present(bin: &Path) -> bool {
    Run::new(bin, &["image", "inspect", "--format", "{{.Id}}", &TAG], Duration::from_secs(30))
        .go()
        .await
        .is_ok_and(|out| out.ok())
}

/// Writes the files into a folder of their own and builds the image from it.
async fn build(bin: &Path) -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    write_context(dir.path())?;
    tracing::info!(tag = TAG.as_str(), "building the computer image");
    let context = dir.path().display().to_string();
    let out = Run::new(bin, &["build", "--pull", "--tag", &TAG, &context], BUILD).go().await?;
    if out.timed_out {
        bail!("it took longer than {} minutes", BUILD.as_secs() / 60);
    }
    if !out.ok() {
        // `docker build` writes its progress and its error to the error stream.
        bail!("{}", brief(&out.stderr.text()));
    }
    tracing::info!(tag = TAG.as_str(), "the computer image is built");
    Ok(())
}

fn write_context(root: &Path) -> anyhow::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    for (path, bytes) in FILES {
        let to: PathBuf = root.join(path);
        std::fs::create_dir_all(to.parent().expect("every file is in a folder"))?;
        std::fs::write(&to, bytes)?;
        let mode = if path.starts_with("rootfs/usr/local/bin/") { 0o755 } else { 0o644 };
        std::fs::set_permissions(&to, std::fs::Permissions::from_mode(mode))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A file added to `computer-image/` and left out of `FILES` would be missing from the built image.
    #[test]
    fn every_file_of_the_image_is_built_in() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("computer-image");
        let mut on_disk = vec![];
        let mut dirs = vec![root.clone()];
        while let Some(dir) = dirs.pop() {
            for entry in std::fs::read_dir(dir).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    dirs.push(path);
                } else if path.file_name().is_some_and(|n| n != ".DS_Store") {
                    on_disk.push(path.strip_prefix(&root).unwrap().to_string_lossy().into_owned());
                }
            }
        }
        on_disk.sort();
        let mut listed: Vec<String> = FILES.iter().map(|(p, _)| (*p).to_owned()).collect();
        listed.sort();
        assert_eq!(on_disk, listed);
    }

    #[test]
    fn the_context_keeps_the_helpers_runnable() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        write_context(dir.path()).unwrap();
        let mode = |p: &str| std::fs::metadata(dir.path().join(p)).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode("rootfs/usr/local/bin/orb-session"), 0o755);
        assert_eq!(mode("Dockerfile"), 0o644);
        assert!(TAG.starts_with("openrustbot-computer:") && TAG.len() == NAME.len() + 13);
    }
}

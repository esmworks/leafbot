# Changelog

Notable changes to Leaf Bot, newest first. This is the Rust Leaf Bot; it continues the version numbers of the
earlier Leaf Bot, whose last release was 0.17.1, so that a person moving over sees a newer release, not an older one.
While the version is 0.x, a minor release may change the data format or the API; the server migrates its database on
start.

## Unreleased

### Added

- The desktop app is built as `Leaf Bot.app` (`apps/desktop/bundle.sh`), with the server beside it and its icon, and
  can be signed, notarized and put in a disk image for people to install.
- The desktop app updates itself from Leaf Bot's GitHub releases: it looks at start and every six hours, downloads a
  newer version, takes it only when it is signed by the same developer, and installs it on a restart (Settings ›
  Hakkında, or the question it asks) or when it quits. A copy that cannot replace itself (unsigned, run from a disk
  image, or in a folder that is not yours to write) says a new version is out and opens its page.
  `apps/desktop/bundle.sh --update` makes the files a release needs for it.
- Links carry the product's name: a pairing link and a copied chat link start with `leafbot://`. The desktop app
  now opens such links itself (a chat link opens the chat, a pairing link fills the add-server form for you to
  confirm), as does the phone app; `openrustbot://` links, and the earlier app's `leafbot://thread/` links, still
  open.
- The desktop app shows a bot's answer or question as a Mac notification while its window is in the background or
  shows another chat; clicking one opens that chat. Settings › Bildirimler › Bu Mac sets how much comes (all, only
  what waits for you, none), and muted bots stay quiet.

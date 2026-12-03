# openrustbot icon

- `icon.icon/` macOS Icon Composer file (desktop); `AppIcon.icon/` the same for iOS (`squares: shared`)
- `icon.png` 512 desktop, `icon-1024.png` iOS/App Store, `logo.png` 256
- `web/` favicons, PWA and apple-touch icons; `extension/` Chrome extension and store icon; `android/` adaptive layers
- `trayTemplate.png`, `@2x`, `@3x` (16, 32, 48) macOS menu-bar template icons, black on transparent so the system
  tints them for light and dark menu bars. They use the logo's cut-off silhouette, the same shape as the app icon, so
  the menu bar and the Dock read as one product. At 16 and 32 px the eyes are opened up a little; at true scale they
  would close to a grey smudge
- `android-icon-monochrome.png` is colourless and copied as it was; the tray icons are drawn from it

Background fill: #5B1D0A. Bot mid-tone: #CD4316.

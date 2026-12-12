# OpenRustBot icon

- `icon.icon/` macOS Icon Composer file (desktop); `AppIcon.icon/` the same for iOS (`squares: shared`)
- `icon.png` 512 desktop, `icon-1024.png` iOS/App Store, `logo.png` 256
- `web/` favicons, PWA and apple-touch icons; `extension/` Chrome extension and store icon; `android/` adaptive layers
- `trayTemplate.png`, `@2x`, `@3x` (22, 44, 66) macOS menu-bar template icons, black on transparent so the system
  tints them for light and dark menu bars. The canvas is the bar's 22 pt height, since the image is drawn at that
  height; the desktop app uses the 44 px one, which lands pixel for pixel on a Retina screen. The face is the logo's
  circle made whole and set about two thirds of the bar high (15, 30, 45 px), so it sits at the size of the other
  menu-bar icons instead of filling the bar edge to edge. The eyes keep the logo's tilt and spacing but are moved
  in a little and opened up; at true scale they would close to a grey smudge
- `android-icon-monochrome.png` is colourless and copied as it was; the tray icons' circle and eyes are measured
  from it

Background fill: #3D4553 (slate). Bot mid-tone: #A54725 (rust). The rust bot on a slate ground keeps the icon apart
from the earlier Leaf Bot app, which used the same shape in green, and the rust ties it to the name.

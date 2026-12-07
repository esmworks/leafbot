#!/bin/sh
# Builds "Leaf Bot.app": the desktop app with the server beside it, so the app can start a server of its own on this
# computer. macOS keeps notifications, the leafbot:// and openrustbot:// links and the app's name and icon by its bundle, which a
# bare program does not have.
#
#   apps/desktop/bundle.sh [--sign IDENTITY] [--notarize KEYCHAIN_PROFILE] [--dmg]
#
# --sign signs with hardened runtime (a "Developer ID Application" identity, for people outside the App Store);
# --notarize sends the signed app to Apple with credentials kept by `xcrun notarytool store-credentials` and staples
# the ticket; --dmg wraps the app in a disk image (signed and notarized too when the app is). The result is in
# apps/desktop/target/bundle. Release builds keep proc-macros unstripped, which a stripped one fails to load.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
sign="" notarize="" dmg=""
while [ $# -gt 0 ]; do
  case "$1" in
    --sign) sign="$2"; shift 2 ;;
    --notarize) notarize="$2"; shift 2 ;;
    --dmg) dmg=1; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
if [ -n "$notarize" ] && [ -z "$sign" ]; then
  echo "--notarize needs --sign: Apple notarizes signed apps only" >&2
  exit 2
fi

version=$(sed -n 's/^version = "\(.*\)"/\1/p' "$here/Cargo.toml" | head -n 1)
export CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_STRIP=false

echo "building the server and the desktop app $version (release)"
# Each workspace builds in its own folder: a build folder shared between checkouts can link one checkout's crate into
# another's program.
(cd "$root" && CARGO_BUILD_BUILD_DIR="$root/target" cargo build --release --bin openrustbot-server)
(cd "$here" && CARGO_BUILD_BUILD_DIR="$here/target" cargo build --release)
server_bin="$root/target/release/openrustbot-server"
desktop_bin="$here/target/release/openrustbot-desktop"

out="$here/target/bundle"
app="$out/Leaf Bot.app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$desktop_bin" "$app/Contents/MacOS/openrustbot-desktop"
cp "$server_bin" "$app/Contents/MacOS/openrustbot-server"
sed "s/@VERSION@/$version/g" "$here/macos/Info.plist" > "$app/Contents/Info.plist"

# The icon, every size macOS asks for, from the 1024 px one.
iconset="$out/AppIcon.iconset"
rm -rf "$iconset"
mkdir -p "$iconset"
for size in 16 32 128 256 512; do
  sips -z $size $size "$root/assets/icon/icon-1024.png" --out "$iconset/icon_${size}x${size}.png" >/dev/null
  double=$((size * 2))
  sips -z $double $double "$root/assets/icon/icon-1024.png" --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$iconset" -o "$app/Contents/Resources/AppIcon.icns"
rm -rf "$iconset"

if [ -n "$sign" ]; then
  echo "signing as $sign"
  # Inside out: the server first, then the app that holds it.
  codesign --force --timestamp --options runtime --entitlements "$here/macos/entitlements.plist" --sign "$sign" "$app/Contents/MacOS/openrustbot-server"
  codesign --force --timestamp --options runtime --entitlements "$here/macos/entitlements.plist" --sign "$sign" "$app"
  codesign --verify --strict --deep "$app"
else
  # The linker's own signature names the binary, not the bundle; macOS keys notification permission and the URL
  # scheme to the bundle id, so seal the app ad hoc to bind its Info.plist even when it is only for this Mac.
  codesign --force --sign - "$app/Contents/MacOS/openrustbot-server"
  codesign --force --sign - "$app"
fi

if [ -n "$notarize" ]; then
  echo "notarizing (this waits for Apple)"
  zip="$out/Leaf Bot.zip"
  ditto -c -k --keepParent "$app" "$zip"
  xcrun notarytool submit "$zip" --keychain-profile "$notarize" --wait
  xcrun stapler staple "$app"
  rm -f "$zip"
fi

if [ -n "$dmg" ]; then
  image="$out/LeafBot-$version.dmg"
  stage="$out/dmg"
  rm -rf "$stage" "$image"
  mkdir -p "$stage"
  cp -R "$app" "$stage/"
  ln -s /Applications "$stage/Applications"
  hdiutil create -volname "Leaf Bot" -srcfolder "$stage" -ov -format UDZO "$image" >/dev/null
  rm -rf "$stage"
  if [ -n "$sign" ]; then
    codesign --force --timestamp --sign "$sign" "$image"
  fi
  if [ -n "$notarize" ]; then
    xcrun notarytool submit "$image" --keychain-profile "$notarize" --wait
    xcrun stapler staple "$image"
  fi
  echo "$image"
fi
echo "$app"

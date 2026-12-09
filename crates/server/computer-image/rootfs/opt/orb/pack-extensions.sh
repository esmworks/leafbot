#!/bin/sh
# Run once while the image is built. Packs the extensions of ours (security keys, cookie notices), each with a key made
# for this build alone and thrown away at once (so no signing key is kept anywhere), and installs them, the 1Password
# extension and uBlock Origin Lite, through Chrome's managed policy:
# - Policy is the one way Google Chrome still takes an extension of ours (it no longer honours --load-extension), and an
#   extension it installs carries no "review this extension" warning and cannot be removed from the browser's menu.
# - Chrome only lets the extension that has its id in the native-messaging host's list start orb-key-host, so the id
#   (which follows from the key) is written into that list here.
# - 1Password comes from the Chrome Web Store, installed and on: the person may switch it off but not remove it, and it
#   fills nothing until they sign in to it.
# - The cookie-notice extension turns down a site's optional cookies when its notice asks, so the notice does not lie
#   over the page the bot or the person works on; a notice with no way to refuse is left alone, nothing is accepted.
# - uBlock Origin Lite comes from the Chrome Web Store the same way. Ads and trackers are most of what a page holds in
#   memory, and the computer gives the Mac back what its browser does not hold; a site that breaks without its ads can
#   be let through in the extension, or the extension switched off.
# Every extension Chrome installs by policy must be named in one policy file: two files naming ExtensionSettings do not
# merge, one wins.
set -eu

# Packs the extension in /opt/orb/$1 into /opt/orb/$1.crx with its update manifest /opt/orb/$1.xml, and prints its id.
pack() {
  src=/opt/orb/$1
  key=$(mktemp)
  profile=$(mktemp -d)
  openssl genrsa -out "$key" 2048 2>/dev/null
  google-chrome-stable --no-sandbox --user-data-dir="$profile" --pack-extension="$src" --pack-extension-key="$key" >/dev/null 2>&1 || true
  [ -s "$src.crx" ] || { echo "the $1 extension was not packed" >&2; exit 1; }
  id=$(openssl rsa -in "$key" -pubout -outform DER 2>/dev/null | sha256sum | head -c 32 | tr 0-9a-f a-p)
  rm -rf "$key" "$profile" /root/.config/google-chrome
  chmod 644 "$src.crx"
  version=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["version"])' "$src/manifest.json")
  cat > "/opt/orb/$1.xml" <<XML
<?xml version='1.0' encoding='UTF-8'?>
<gupdate xmlns='http://www.google.com/update2/response' protocol='2.0'>
  <app appid='$id'><updatecheck codebase='file://$src.crx' version='$version' /></app>
</gupdate>
XML
  echo "$id"
}

id=$(pack keys)
consent=$(pack consent)

cat > /etc/opt/chrome/policies/managed/extensions.json <<JSON
{
  "ExtensionSettings": {
    "$id": {"installation_mode": "force_installed", "update_url": "file:///opt/orb/keys.xml"},
    "$consent": {"installation_mode": "force_installed", "update_url": "file:///opt/orb/consent.xml"},
    "aeblfdkhhhdcdjpifhhbdiojplfjncoa": {
      "installation_mode": "normal_installed",
      "update_url": "https://clients2.google.com/service/update2/crx"
    },
    "ddkjiahejlhfcafbddmgiahcphecmpfh": {
      "installation_mode": "normal_installed",
      "update_url": "https://clients2.google.com/service/update2/crx"
    }
  }
}
JSON

mkdir -p /etc/opt/chrome/native-messaging-hosts
cat > /etc/opt/chrome/native-messaging-hosts/com.openrustbot.keys.json <<JSON
{
  "name": "com.openrustbot.keys",
  "description": "Carries the browser's security-key requests to the owner's app",
  "path": "/usr/local/bin/orb-key-host",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$id/"]
}
JSON

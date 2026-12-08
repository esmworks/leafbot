#!/bin/sh
# Builds the relay tunnel (crates/phone-tunnel) for the iPhone and the simulator, and wraps the two static libraries
# in Tunnel.xcframework, which the app links. Run it after the relay's code changes; the framework is not kept in git.
#   ./tunnel.sh          device and simulator
#   ./tunnel.sh sim      the simulator only, for a quicker first build
set -eu
cd "$(dirname "$0")"
root=$(cd ../.. && pwd)
# This worktree's own build folder: a build folder shared between worktrees mixes their builds.
export CARGO_BUILD_BUILD_DIR="$root/target"
# Stripping the build scripts' proc-macros breaks a release build.
export CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_STRIP=false
export IPHONEOS_DEPLOYMENT_TARGET=18.0
targets="aarch64-apple-ios-sim"
[ "${1:-}" = "sim" ] || targets="aarch64-apple-ios $targets"
args=""
for t in $targets; do
  (cd "$root" && cargo build --release -p phone-tunnel --target "$t")
  args="$args -library $root/target/$t/release/libphone_tunnel.a -headers $root/crates/phone-tunnel/include"
done
rm -rf Tunnel.xcframework
# shellcheck disable=SC2086
xcodebuild -create-xcframework $args -output Tunnel.xcframework >/dev/null
echo "Tunnel.xcframework: $targets"

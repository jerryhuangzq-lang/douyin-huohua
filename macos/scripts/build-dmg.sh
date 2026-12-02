#!/bin/bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
macos_dir="$(cd "$script_dir/.." && pwd -P)"
repo_dir="$(cd "$macos_dir/.." && pwd -P)"
arch=
node_version=
identity="${SIGN_IDENTITY:--}"
agent=com.jerryhuang.douyin-huohua.app.plist

die() {
  printf '%s\n' "$*" >&2
  exit 1
}

while (( $# )); do
  case "$1" in
    --arch) (( $# >= 2 )) || die "Missing value for --arch"; arch="$2"; shift 2 ;;
    --node-version) (( $# >= 2 )) || die "Missing value for --node-version"; node_version="$2"; shift 2 ;;
    *) die "Usage: build-dmg.sh --arch arm64|x64|universal [--node-version vXX.Y.Z]" ;;
  esac
done
case "$arch" in arm64|x64|universal) ;; *) die "Expected --arch arm64|x64|universal" ;; esac
[[ -f "$macos_dir/Package.swift" ]] || die "Missing macos/Package.swift. Finish the Swift app before building a DMG."

fetch_args=(--arch "$arch")
if [[ -n "$node_version" ]]; then
  fetch_args+=(--version "$node_version")
fi
node_path="$("$script_dir/fetch-node.sh" "${fetch_args[@]}")"

build_swift() (
  cd "$macos_dir"
  local target="$1" bin_dir
  swift build -c release --arch "$target" >&2 || die "Swift release build failed for $target."
  bin_dir="$(swift build -c release --arch "$target" --show-bin-path)" || die "Could not determine the Swift executable directory for $target."
  [[ -x "$bin_dir/DouyinHuohua" ]] || die "Missing Swift executable at $bin_dir/DouyinHuohua. Finish the DouyinHuohua executable target before packaging."
  printf '%s\n' "$bin_dir/DouyinHuohua"
)

dist="$macos_dir/dist"
mkdir -p "$dist"
work="$(mktemp -d "$dist/.package.XXXXXX")"
trap 'rm -rf "$work"' EXIT
image="$work/image"
app="$image/DouyinHuohua.app"
contents="$app/Contents"
mkdir -p "$contents/MacOS" "$contents/Helpers" "$contents/Library/LaunchAgents" "$contents/Resources/core"

case "$arch" in
  arm64) executable="$(build_swift arm64)"; cp "$executable" "$contents/MacOS/DouyinHuohua" ;;
  x64) executable="$(build_swift x86_64)"; cp "$executable" "$contents/MacOS/DouyinHuohua" ;;
  universal)
    arm="$(build_swift arm64)"
    intel="$(build_swift x86_64)"
    lipo -create "$arm" "$intel" -output "$contents/MacOS/DouyinHuohua"
    ;;
esac
chmod 755 "$contents/MacOS/DouyinHuohua"
cp "$node_path" "$contents/Helpers/node"
cp "$macos_dir/Resources/$agent" "$contents/Library/LaunchAgents/$agent"
cp "$repo_dir/config.json" "$contents/Resources/core/"
cp "$repo_dir/package.json" "$contents/Resources/core/"
cp -R "$repo_dir/scripts" "$contents/Resources/core/"
cp "$macos_dir/Resources/AppIcon.icns" "$contents/Resources/AppIcon.icns"

version="$(plutil -extract version raw -o - "$repo_dir/package.json")"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "Expected a numeric major.minor.patch package version, got: $version"
cp "$macos_dir/Resources/Info.plist" "$contents/Info.plist"
plutil -replace CFBundleShortVersionString -string "$version" "$contents/Info.plist"
plutil -replace CFBundleVersion -string "$version" "$contents/Info.plist"
plutil -lint "$contents/Info.plist" "$contents/Library/LaunchAgents/$agent"

xattr -cr "$app"
if [[ "$identity" == - ]]; then
  codesign --force --sign - --timestamp=none "$app"
else
  codesign --force --sign "$identity" --options runtime --timestamp \
    --entitlements "$script_dir/node.entitlements" "$contents/Helpers/node"
  codesign --force --sign "$identity" --options runtime --timestamp \
    --entitlements "$script_dir/app.entitlements" "$app"
fi
codesign --verify --deep --strict --verbose=2 "$app"
codesign -dv "$contents/Helpers/node"

bundled_version="$(env -i PATH=/usr/bin:/bin "$contents/Helpers/node" "$contents/Resources/core/scripts/huohua.js" --version)" \
  || die "Bundled huohua.js --version check failed."
[[ "$bundled_version" == "$version" ]] \
  || die "Bundled huohua.js version check failed: expected $version, got $bundled_version"

ln -s /Applications "$image/Applications"
dmg="DouyinHuohua-$arch.dmg"
hdiutil create -format UDZO -volname "DouyinHuohua" -srcfolder "$image" "$work/$dmg"

if [[ -e "$dist/DouyinHuohua.app" || -L "$dist/DouyinHuohua.app" ]]; then
  mv "$dist/DouyinHuohua.app" "$work/previous.app"
fi
if ! mv "$app" "$dist/DouyinHuohua.app"; then
  if [[ -e "$work/previous.app" || -L "$work/previous.app" ]]; then
    mv "$work/previous.app" "$dist/DouyinHuohua.app"
  fi
  die "Could not publish the application bundle."
fi
mv -f "$work/$dmg" "$dist/$dmg"
du -sh "$dist/DouyinHuohua.app" "$dist/$dmg"

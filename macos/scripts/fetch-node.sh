#!/bin/bash
set -euo pipefail

macos_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
version=v22.23.5
arch=

die() {
  printf '%s\n' "$*" >&2
  exit 1
}

while (( $# )); do
  case "$1" in
    --version) (( $# >= 2 )) || die "Missing value for --version"; version="$2"; shift 2 ;;
    --arch) (( $# >= 2 )) || die "Missing value for --arch"; arch="$2"; shift 2 ;;
    *) die "Usage: fetch-node.sh [--version vXX.Y.Z] --arch arm64|x64|universal" ;;
  esac
done
[[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "Invalid Node version: $version"
case "$arch" in arm64|x64|universal) ;; *) die "Expected --arch arm64|x64|universal" ;; esac

cache="$macos_dir/.cache/node/$version"
base_url="https://nodejs.org/dist/$version"
mkdir -p "$cache"
work="$(mktemp -d "$cache/.fetch.XXXXXX")"
trap 'rm -rf "$work"' EXIT
checksums="$cache/SHASUMS256.txt"

download() {
  printf 'Downloading %s\n' "$1" >&2
  curl --fail --silent --show-error --proto '=https' --retry 2 --connect-timeout 15 \
    --output "$2" "$base_url/$1"
}

if [[ ! -f "$checksums" ]]; then
  download SHASUMS256.txt "$work/SHASUMS256.txt"
  mv -f "$work/SHASUMS256.txt" "$checksums"
fi

fetch_arch() {
  local target="$1" archive cached input expected actual member
  archive="node-$version-darwin-$target.tar.gz"
  cached="$cache/$archive"
  input="$cached"
  expected="$(awk -v name="$archive" '$2 == name { print $1 }' "$checksums")"
  [[ "$expected" =~ ^[0-9a-f]{64}$ ]] || die "Missing or ambiguous SHA256 for $archive"
  if [[ ! -f "$cached" ]]; then
    input="$work/$archive"
    download "$archive" "$input"
  fi
  actual="$(shasum -a 256 < "$input")"
  actual="${actual%% *}"
  if [[ "$actual" != "$expected" ]]; then
    rm -f "$input"
    die "SHA256 mismatch for $archive (expected $expected, got $actual)"
  fi
  printf 'SHA256 verified: %s  %s\n' "$actual" "$archive" >&2
  if [[ "$input" != "$cached" ]]; then
    mv -f "$input" "$cached"
  fi

  member="node-$version-darwin-$target/bin/node"
  tar -xOzf "$cached" "$member" > "$work/node-$target"
  chmod 755 "$work/node-$target"
}

if [[ "$arch" == universal ]]; then
  fetch_arch arm64
  fetch_arch x64
  lipo -create "$work/node-arm64" "$work/node-x64" -output "$work/node-universal"
  chmod 755 "$work/node-universal"
else
  fetch_arch "$arch"
fi

output="$cache/$arch"
mkdir -p "$output"
mv -f "$work/node-$arch" "$output/node"
printf '%s\n' "$output/node"

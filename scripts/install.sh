#!/bin/bash
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "$0")/.." && pwd)"
# Override with HUOHUA_LABEL=com.example.douyin-huohua; default is per-user.
LABEL="${HUOHUA_LABEL:-com.$(id -un).douyin-huohua}"
# State/log dir; written into the plist so manual and scheduled runs share it.
HUOHUA_HOME="${HUOHUA_HOME:-$HOME/.douyin-huohua}"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

find_node() {
  local candidate
  for candidate in /opt/homebrew/bin/node /usr/local/bin/node "$(command -v node || true)"; do
    if [[ -n "$candidate" && -x "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

xml_escape() {
  local s="$1"
  local dq='"' sq="'"
  s="${s//&/&amp;}"
  s="${s//</&lt;}"
  s="${s//>/&gt;}"
  s="${s//"$dq"/&quot;}"
  s="${s//"$sq"/&apos;}"
  printf '%s' "$s"
}

render_plist() {
  local node_bin="$1"
  local esc_label esc_node esc_skill esc_home
  esc_label="$(xml_escape "$LABEL")"
  esc_node="$(xml_escape "$node_bin")"
  esc_skill="$(xml_escape "$SKILL_DIR")"
  esc_home="$(xml_escape "$HUOHUA_HOME")"

  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$esc_label</string>
  <key>ProgramArguments</key>
  <array>
    <string>$esc_node</string>
    <string>$esc_skill/scripts/huohua.js</string>
    <string>--run</string>
    <string>--scheduled</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$esc_skill</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HUOHUA_HOME</key>
    <string>$esc_home</string>
  </dict>
  <key>StartInterval</key>
  <integer>600</integer>
  <key>StandardOutPath</key>
  <string>$esc_home/launchd.out.log</string>
  <key>StandardErrorPath</key>
  <string>$esc_home/launchd.err.log</string>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
EOF
}

if [[ "${1:-}" == "--uninstall" ]]; then
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "Uninstalled $LABEL"
  exit 0
fi

NODE_BIN="$(find_node || true)"
if [[ -z "$NODE_BIN" ]]; then
  echo "node not found in /opt/homebrew/bin, /usr/local/bin, or PATH" >&2
  exit 1
fi

if [[ "${1:-}" == "--print-plist" ]]; then
  render_plist "$NODE_BIN"
  exit 0
fi

mkdir -p "$HOME/Library/LaunchAgents" "$HUOHUA_HOME"
TMP_PLIST="$(mktemp "$PLIST.XXXXXX")"
trap 'rm -f "$TMP_PLIST"' EXIT
render_plist "$NODE_BIN" > "$TMP_PLIST"
plutil -lint "$TMP_PLIST" >/dev/null
mv -f "$TMP_PLIST" "$PLIST"
trap - EXIT

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Installed $LABEL (checks every 10 min while awake; at most one scheduled attempt per Beijing day)"
echo "Run now: launchctl kickstart -k gui/$(id -u)/$LABEL"

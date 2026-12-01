#!/bin/zsh
# Sends the 续火花 sticker to everyone on the saved list (~/.douyin-huohua/list.json).
# Shortcuts and launchd start with a bare PATH, so look for node in the usual install spots.
for node in /opt/homebrew/bin/node /usr/local/bin/node "$(command -v node)"; do
  [[ -x "$node" ]] && exec "$node" "$(dirname "$0")/huohua.js" --run
done
echo "node not found" >&2
exit 127

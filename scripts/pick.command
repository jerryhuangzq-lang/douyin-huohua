#!/bin/zsh
# Opens the send-list picker page in Chrome; never sends anything.
# Shortcuts and launchd start with a bare PATH, so look for node in the usual install spots.
for node in /opt/homebrew/bin/node /usr/local/bin/node "$(command -v node)"; do
  [[ -x "$node" ]] && exec "$node" "$(dirname "$0")/huohua.js" --pick-ui
done
echo "node not found" >&2
exit 127

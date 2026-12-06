---
name: douyin-huohua
description: 抖音网页版自动续火花。检测私信列表里灰色火花（gray_normal）或「重燃中」的会话，逐个点开，从表情面板发送「续火花」贴纸。Use when the user says 续火花、续火、douyin streak, or asks to keep Douyin chat streaks alive.
---

# Douyin 自动续火花

> ⚠️ 本 skill 会自动向其他用户发送消息，可能违反抖音使用条款，账号风险自负；详见 README.md「免责声明」。Only send when the user explicitly wants it.

Drive the user's logged-in Chrome (web Douyin) to send the built-in `续火花` sticker to every chat that needs it today.

## Send list (`--pick-ui` or `--pick`)

Run `--pick-ui` to open the browser picker. The page can save the list and send mode. Two launchers (they find node under `/opt/homebrew/bin` or `/usr/local/bin`, so a bare Shortcuts PATH is fine) go in a macOS Shortcuts “Run Shell Script” action:

```sh
<repo>/scripts/pick.command   # edit the list (never sends)
<repo>/scripts/run.command    # send to the saved list now
```

Run `--pick` in an interactive terminal. It lists recent conversations from the last 92 days, with a five-minute scan limit. Unknown date labels are kept. On the first visit, conversations with any flame or `重燃中` are checked. Later visits restore the saved list. Toggle numbered rows with input such as `3 5-7`, `a` (all), or `n` (none). Press `m` to toggle manual or scheduled sending, Enter to save, or `q` to quit without saving. If the scan times out, unvisited names stay saved.

Manual is the default. `--run` sends to the saved choices and `--dry-run` previews them. LaunchAgent sends only when scheduled mode is saved. Both modes skip chats already sent to on the current Beijing day, and any name that appears on more than one chat within the 92-day window (checked by a read-only scan before processing outstanding recipients). Saved names older than the window are still walked to in the list. When the file is absent, scheduled runs use the original gray flame and `重燃中` criteria. An empty saved list sends nothing.

## Commands

Run these from the directory containing this `SKILL.md` (the repo root or the installed skill dir).

```bash
# Self-check pure classification logic (safe, no Chrome)
node scripts/huohua.js --self-test

# Scan all chats, edit and save the send list (interactive)
node scripts/huohua.js --pick-ui

# Terminal picker
node scripts/huohua.js --pick

# List targets, send nothing
node scripts/huohua.js --dry-run

# Send now (asks no confirmation; only run when user wants messages sent)
node scripts/huohua.js --run

# Send to one selected chat by exact name
node scripts/huohua.js --run --only "是啊R^ose"

# Recover from a false-negative verification: mark this run's failures as sent
node scripts/huohua.js --mark-failed

# Mark given chats as already sent today (so they are skipped), without sending
node scripts/huohua.js --mark-sent "好友名" "另一个好友"

# Install / remove the launchd job (checks every 10 min while awake; sends at most one round per day; failures before any sticker click retry at the next check)
# launchd label defaults to com.<user>.douyin-huohua; override with HUOHUA_LABEL=...
bash scripts/install.sh
bash scripts/install.sh --uninstall
```

## Important: sandbox

The in-session Bash sandbox blocks `osascript`, so `--dry-run` / `--run` fail there with `Operation not permitted` or AppleScript errors. Run them in the user's own shell instead: tell the user to type

```
! node scripts/huohua.js --dry-run
```

The launchd job runs outside the sandbox and does not need Claude running.

## Behaviour

1. Reuse an existing `douyin.com/chat` Chrome tab; open `https://www.douyin.com/chat?isPopup=1` if none exists.
2. Wait for the full-page chat (search box and conversation rows present); reload once if it does not load.
3. Read the saved list, then scan the conversation list over the 92-day window (read-only, no clicks) to find names shared by two chats; those are skipped. Without a list, scheduled runs scan the short window for gray / `重燃中` chats instead.
4. Open each target only by walking the conversation list (top to bottom, a page at a time; at the bottom wait for lazy-loaded rows, then restart from the top once). The IM search is never used to open chats (it often hangs); cleanup only clears `searchInput` if present. A name mounted twice at once is refused. Verify `document.title` against the selected name before sending.
5. Focus the editor, open the emoji panel (`emojiButton`), and click the sticker image (`emojiItemImage`, falling back to `img`) whose description is `续火花`. Clicking the outer item does nothing; never use Enter to send. All page selectors live in `config.json` and are validated at startup.
6. Success = the sticker image click returned without error. Do not verify by flame color or message count: the flame stays gray until the other side replies, and the virtualised message list lags behind. A click counts as sent.
7. A shared macOS lock serializes scans and sends. A busy manual command exits 75. Interrupted sticker clicks stay pending for that Beijing day and are skipped on retry. Use `--mark-sent` after confirming delivery. Done chats are recorded in `~/.douyin-huohua/last-run.json` keyed by date, so re-running the same day sends nothing twice.
8. Results go to `~/.douyin-huohua/huohua.log` and a macOS notification; exit 1 if any chat failed, 2 on Chrome/login failure or when the run aborts because the page had no focus.

## Troubleshooting

- If a selected chat is missing, check the saved list, same-name warnings, and the page selectors in `config.json`.
- `not authorized to send Apple events` / `-1743` → grant Automation access to `osascript` or the launcher in System Settings → Privacy & Security → Automation.
- Not logged in → open Douyin in Chrome and log in; the skill never handles credentials.
- Mac asleep → launchd coalesces missed intervals and fires once on wake. A scheduled run claims the Beijing day before it starts, so a failed attempt is not retried until the next day; use `--run` to force another attempt.

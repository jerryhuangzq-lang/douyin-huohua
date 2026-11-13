---
name: douyin-huohua
description: 抖音网页版自动续火花。检测私信列表里灰色火花（gray_normal）或「重燃中」的会话，逐个点开，从表情面板发送「续火花」贴纸。Use when the user says 续火花、续火、douyin streak, or asks to keep Douyin chat streaks alive.
---

# Douyin 自动续火花

> ⚠️ 本 skill 会自动向其他用户发送消息，可能违反抖音使用条款，账号风险自负；详见 README.md「免责声明」。Only send when the user explicitly wants it.

Drive the user's logged-in Chrome (web Douyin) to send the built-in `续火花` sticker to every chat that needs it today.

## What counts as "needs it"

- Flame icon is gray: `img.commonStreakicon[src*="gray_normal"]`
- Conversation text contains `重燃中` (e.g. `重燃中 1/3`)
- Colored flame (`normal_normal.png`) and chats without a flame are skipped.

## Commands

Run these from the directory containing this `SKILL.md` (the repo root or the installed skill dir).

```bash
# Self-check pure classification logic (safe, no Chrome)
node scripts/huohua.js --self-test

# List targets, send nothing
node scripts/huohua.js --dry-run

# Send now (asks no confirmation; only run when user wants messages sent)
node scripts/huohua.js --run

# Send to one chat only (exact name first, substring fallback)
node scripts/huohua.js --run --only "是啊R^ose"

# Same, but send even if the flame is not gray / not 重燃中
node scripts/huohua.js --run --only "是啊R^ose" --force

# Recover from a false-negative verification: mark this run's failures as sent
node scripts/huohua.js --mark-failed

# Mark given chats as already sent today (so they are skipped), without sending
node scripts/huohua.js --mark-sent "好友名" "另一个好友"

# Install / remove the launchd job (checks every 10 min while awake; runs at most once per day)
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
3. Scroll the whole conversation list (it is virtualised; only ~12 rows are mounted at a time) and classify every chat by flame icon and `重燃中` text.
4. Open each target by clicking its row in the conversation list (scan order, top to bottom; scroll down a page if not mounted, restart from the top once). The IM search is only a fallback. The row must match the name exactly. A chat counts as open only when `document.title` matches the target name (exact, else letters/digits only); otherwise nothing is sent.
5. Focus the editor, open the emoji panel (`.messageMsgInputiconAction`), and click the sticker image (`.emojiEmojiItemimgBox`) whose description is `续火花`. Clicking the outer item does nothing; never use Enter to send.
6. Success = the sticker image click returned without error. Do not verify by flame color or message count: the flame stays gray until the other side replies, and the virtualised message list lags behind. A click counts as sent.
7. Done chats are recorded in `~/.douyin-huohua/last-run.json` keyed by date, so re-running the same day sends nothing twice.
8. Results go to `~/.douyin-huohua/huohua.log` and a macOS notification; exit 1 if any chat failed, 2 on Chrome/login failure or when the run aborts because the page had no focus.

## Troubleshooting

- `0 targets` while the list clearly shows gray flames → Douyin changed its DOM; update `config.json` selectors.
- `not authorized to send Apple events` / `-1743` → grant Automation access to `osascript` or the launcher in System Settings → Privacy & Security → Automation.
- Not logged in → open Douyin in Chrome and log in; the skill never handles credentials.
- Mac asleep → launchd coalesces missed intervals and fires once on wake. A scheduled run claims the Beijing day before it starts, so a failed attempt is not retried until the next day; use `--run` to force another attempt.

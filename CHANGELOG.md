# Changelog

## 2026-12-07 - v0.2.8

- When the Douyin page has no focus, Chrome is now brought forward a second time with a longer wait (0.8 s, then 1.5 s) before the page counts as unfocused. A run started from the app's 立即发送 button no longer aborts about a second in because Chrome was slow to come forward. Applies to the scan, the list walk and the resend after a rescan.
- v0.2.7's list-order walk was verified on a real Chrome run: all saved friends were sent in screen order.

## 2026-12-07 - v0.2.7

- Fast path now follows today's chat list order: it walks the list once from the top and sends to every saved friend it reaches, instead of looking friends up one by one in saved-list order. It stops once a whole page is older than 92 days or at the bottom, then makes one more pass from the top for chats that moved up mid-run. It no longer scrolls on into last year's chats.
- Friends the walk never reaches are reported as failed ("not found in the chat list"); if Chrome loses focus they are reported as not tried.
- A friend who switched to Douyin's shared default avatar no longer costs a failed lookup and a rescan every day.
- Independently re-verified (tests and mutation checks); not yet verified on a real Chrome run.

## 2026-12-07 - v0.2.6

- Fix: on the fast path (every due chat has a saved avatar), most chats failed with "Saved conversation identity no longer matches" and got no sticker, because Douyin serves the same avatar from different image hosts. Avatars are now matched by image key.
- A friend who really changed their avatar is re-identified by one full scan in the same run and still gets today's sticker; the new avatar is saved. An avatar shared by several chats (Douyin's default) is not used as an identity.
- Fix: the fast path scrolled to the bottom of the chat list (chats from last year) and back for most friends, about a minute each; each lookup now starts from the top.
- Not yet verified on a real Chrome run.

## 2026-12-05 - v0.2.5

- Fix: a manual `--run --only NAME` no longer marks the whole Beijing day as done, so the daily job still sends to the other friends on the list that day.
- Not yet verified on a real Chrome run or a real background trigger.

## 2026-12-05 - v0.2.4

- Daily job: a failure before any sticker could have been sent (Chrome not open, page not loaded, scan failed, sticker missing) no longer uses up the day; the next 10-minute check tries again. Once a sticker may have been sent, the rest of the Beijing day is skipped as before.
- Repeated daily-job failures notify only once per Beijing day.
- A chat left "pending" by an interrupted manual run no longer makes the daily job rerun every 10 minutes.
- Not yet verified on a real Chrome run or a real background trigger.

## 2026-12-04 - v0.2.3

- Picker opens on the saved list and scans the last 92 days only when 刷新会话 is clicked; re-added friends with a same-name chat are disabled, and saving from the cached view drops unchecked friends.
- Faster sends: when every chat due today already has a verified avatar, the 92-day scan is skipped and chats are opened by name + avatar; otherwise the full scan runs and new avatars are written back to the list.
- App: choose the daily send time in Beijing time (default restorable); the background job sends at most once per Beijing day after that time.
- Not yet verified on a real Chrome run or a real background trigger.

## 2026-12-03 - v0.2.2

- Fix: names containing a non-breaking space (U+00A0) never sent ("opened chat title mismatch"); chat titles are now compared with whitespace collapsed. Chats whose names differ only in whitespace are skipped as same-name duplicates.
- Fix: chats with all-digit names (e.g. `2430`) were sent first regardless of their place in the list, costing a full list walk each; the scan now keeps on-screen order (the picker too).
- App: the daily job pauses when the send list is missing, empty or set to manual — it no longer falls back to the old gray-flame rule — and the toggle can't be turned on without a saved list.
- App: 查看名单 under the result lists failed, skipped and untried chats with the reason; each send replaces the previous result; 「跳过 0」 is hidden.
- Picker: shows its three stages (Chrome / message list / scan) and a specific reason when the scan fails.

## 2026-12-01 - v0.2.1

- Bundle `package.json` so the app’s bundled CLI can report its version. The DMG build checks that version with the bundled Node runtime in a minimal environment.
- Clarify the macOS download, installation, first-run picker, and daily schedule instructions.

## 2026-12-01 - v0.2.0: native macOS app

- New `DouyinHuohua.app` (Apple silicon, macOS 13+) with Node v22.23.5 built in: pick friends, send now, daily toggle, Chinese diagnostics with a link to System Settings, run log, and a drawn three-step guide for Chrome's 「允许 Apple 事件中的 JavaScript」.
- Daily runs are an `SMAppService` LaunchAgent inside the app, so Chrome control is granted to the app once (verified in `tccd`: the responsible process is the app, not the bundled node). After an ad-hoc update the app re-registers the agent on launch, because launchd pins it to the old cdhash.
- Send list picker: the 保存 bar stays pinned to the top; a failed save is shown there.
- Script core split into `scripts/lib/chrome.js` and `scripts/lib/state.js`; all page selectors live in `config.json`; shared run lock (busy manual run exits 75).
- Build from source: `bash macos/scripts/build-dmg.sh --arch arm64`; 43 offline Swift tests plus `npm test`.

## 2026-11-13 - open chats by clicking list rows

- After the scan, each target is opened by clicking its row in the conversation list, in scan order. The list is not reset between targets; a row that is not mounted is found by scrolling down a page, restarting from the top once.
- The IM search is now only a fallback; its search cleanup (`returnToList`) runs only after a search-opened chat. The old row fallback after the search was removed.
- New guard: a chat counts as open only when `document.title` equals the target name (exact, else letters/digits only), and the title is checked again right before the sticker click. A click that did not switch chats sends nothing.
- `--self-test` covers 8 title cases.

Result: not yet measured on a full run (search path took about 5.3 s per chat).

## 2026-10-19 - stop scanning once the page is old

- After each page settles, the scan stops when every mounted row was last active more than 10 days ago (`OLD_DAYS`), then sending starts.
- The age comes from the row's time label (`timeStr` selector in `config.json`) via `ageDays`: 刚刚, N分钟前, HH:MM, 昨天, 前天, 周X, MM/DD, YYYY/MM/DD. Unrecognised labels count as recent, so the scan never stops early on a label it cannot read.
- `--self-test` covers 15 label cases.

Result: dry-run scan 96 s -> about 20 s, 34 targets.

## 2026-10-19 - open chats through the search panel (issue #2)

- Search uses only the longest letters/digits run of the name; symbols and emoji are dropped.
- Chrome is activated when the page has no focus, then the search box is clicked after the text is set.
- Only the first page of results is checked; no list walking on a miss. The chat opens by clicking 发消息 on the 联系人 row whose name matches (exact, else letters/digits only). 群聊 rows are never used.
- After each target the script leaves the chat (back button), cancels the search and clears it, and does the same before every scan.
- The scan waits until the mounted rows are unchanged for two polls before scrolling, instead of a fixed interval.

Result: all 38 targets of the day were reached; failures went 11 -> 0 in follow-up runs.

## 2026-10-18 - final report lists names

- End of `--run` now prints the sent, already-sent-today (not re-sent) and failed chat names, not just counts.

## 2026-10-18 - fix missed streak chats (issue #1)

- Scan interval 350 ms -> 1500 ms so async streak icons are rendered before a row is read.
- A later read of the same row without an icon no longer overwrites an earlier read that had one.
- Scan timeout 25 s -> 150 s for long conversation lists.

Result: a run that used to find about 10 targets now finds 30+; 26 sent in one run, 4 more by `--only` retries.

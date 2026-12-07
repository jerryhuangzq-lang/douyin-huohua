"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cp = require("node:child_process");

if (process.env.BEIJING_TEST_TIME) {
  const RealDate = Date;
  global.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [process.env.BEIJING_TEST_TIME])); }
    static now() { return new RealDate(process.env.BEIJING_TEST_TIME).valueOf(); }
  };
}

// The CLI runs in a child process with this file preloaded. Only lockf is real.
if (require.main !== module) {
  const exec = cp.execFileSync;
  const dir = process.env.HUOHUA_HOME;
  let currentChat = "Sample";
  let tops = 0;
  let pages = 0;
  let focusChecks = 0;
  cp.execFileSync = (cmd, args, options) => {
    if (cmd === "/usr/bin/lockf") return exec(cmd, args, options);
    if (cmd !== "osascript") throw new Error("Unexpected external command: " + cmd);
    if (args[0] === "-e") {
      if (String(args[1]).includes("display notification")) fs.appendFileSync(path.join(dir, "notes"), "note\n");
      return "";
    }
    fs.appendFileSync(path.join(dir, "browser"), "probe\n");
    const js = args[2];
    if (js.includes("location.href")) return "https://www.douyin.com/chat";
    if (js.includes("imgBox.click()")) {
      if (process.env.FAIL_EMOJI && (!process.env.FAIL_EMOJI_ON_CHAT || currentChat === process.env.FAIL_EMOJI_ON_CHAT)) {
        return process.env.FAIL_EMOJI;
      }
      fs.appendFileSync(path.join(dir, "clicks"), "click\n");
      fs.appendFileSync(path.join(dir, "sent-order"), currentChat + "\n");
      if (process.env.STOP_AT_CLICK) process.exit(9);
      return "CLICKED";
    }
    if (js.includes("return 'STARTED'")) {
      fs.appendFileSync(path.join(dir, "scans"), "scan\n");
      return process.env.SCAN_REFUSED ? "NO_ITEMS" : "STARTED";
    }
    if (js === require("../scripts/lib/chrome").JS_SCAN_RESULT) {
      if (process.env.REMOVE_LIST_DURING_SCAN) fs.unlinkSync(path.join(dir, "list.json"));
      if (process.env.SCHEDULE_OFF_DURING_SCAN) {
        const saved = JSON.parse(fs.readFileSync(path.join(dir, "list.json"), "utf8"));
        fs.writeFileSync(path.join(dir, "list.json"), JSON.stringify({ ...saved, scheduled: false }));
      }
      const items = process.env.HIDE_SAMPLE
        ? []
        : [{ name: "Sample", avatarSrc: process.env.SAMPLE_AVATAR || "", text: "", iconSrc: "" }];
      if (process.env.OLD_FRIEND_AVATAR !== undefined) {
        items.push({ name: "OldFriend", avatarSrc: process.env.OLD_FRIEND_AVATAR, text: "", iconSrc: "" });
      }
      if (process.env.EXTRA_DUP) items.unshift({ name: "Dup", avatarSrc: "", text: "", iconSrc: "" });
      const ambiguous = [];
      if (process.env.DUPLICATE) ambiguous.push("Sample");
      if (process.env.EXTRA_DUP) ambiguous.push("Dup");
      return JSON.stringify({ items, partial: Boolean(process.env.SCAN_PARTIAL), ambiguous });
    }
    if (js.includes("a.scrollTop=0;")) {
      tops++;
      fs.appendFileSync(path.join(dir, "tops"), "top\n");
      return "OK";
    }
    if (js.includes("JSON.stringify({due:")) {
      // The fast-path walk: first due chat in today's screen order (SCREEN_ORDER; after the
      // second scroll to the top, SCREEN_ORDER_AFTER_WRAP), else list order.
      const names = JSON.parse(js.match(/const NAMES=new Set\((.*)\);/)[1]);
      const order = tops >= 2 && process.env.SCREEN_ORDER_AFTER_WRAP !== undefined
        ? process.env.SCREEN_ORDER_AFTER_WRAP : process.env.SCREEN_ORDER;
      const screen = order !== undefined ? order.split(",") : names;
      const due = screen.find((n) => names.includes(n));
      return JSON.stringify(due === undefined ? { old: true } : { due });
    }
    if (js.includes("matches.length!==1")) {
      fs.appendFileSync(path.join(dir, "row-tries"), "try\n");
      if (process.env.AVATAR_CHANGED && js.includes('const AVATAR="https://example.invalid/fixture.png"')) return "AVATAR_MISMATCH https://example.invalid/now.png";
      const match = js.match(/const NAME=([^\n;]+);/);
      if (match && process.env.FAIL_CHAT === JSON.parse(match[1])) return "NOT_FOUND";
      if (match) currentChat = JSON.parse(match[1]);
      return "CLICKED";
    }
    if (js.includes("NO_SCROLLER")) {
      if (!process.env.SCROLL_PAGES) return "NO_SCROLLER";
      pages++;
      fs.appendFileSync(path.join(dir, "scrolls"), "page\n");
      return pages <= Number(process.env.SCROLL_PAGES) ? "MOVED" : "BOTTOM";
    }
    if (js.includes("[document.title,")) return JSON.stringify([currentChat, true]);
    if (js.includes("return document.title")) return currentChat;
    if (js.includes("document.hasFocus()")) {
      focusChecks++;
      if (process.env.NO_FOCUS) return "N";
      return focusChecks <= Number(process.env.NO_FOCUS_FIRST || 0) ? "N" : "Y";
    }
    if (js.includes("?'YES':'NO'")) return "YES";
    return "OK";
  };
  if (process.env.INTERRUPT_WRITE) {
    const write = fs.writeFileSync;
    fs.writeFileSync = (file, data, ...args) => {
      if (typeof data === "string" && data.includes('"New|"')) {
        write(file, data.slice(0, 3), ...args);
        process.exit(9);
      }
      return write(file, data, ...args);
    };
  }
  if (process.env.FAIL_DONE_SAVE) {
    const write = fs.writeFileSync;
    fs.writeFileSync = (file, data, ...args) => {
      if (typeof data === "string" && data.includes('"done"')) {
        throw Object.assign(new Error("simulated disk full"), { code: "ENOSPC" });
      }
      return write(file, data, ...args);
    };
  }
} else {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "huohua-test-"));
  const app = path.join(dir, "app");
  const script = path.join(app, "scripts/huohua.js");
  fs.cpSync(path.resolve(__dirname, "../scripts"), path.join(app, "scripts"), { recursive: true });
  fs.copyFileSync(path.resolve(__dirname, "../config.json"), path.join(app, "config.json"));
  const state = path.join(dir, "last-run.json");
  const browser = path.join(dir, "browser");
  const clicks = path.join(dir, "clicks");
  function run(args, env = {}) {
    const result = cp.spawnSync(process.execPath, ["-r", __filename, script, ...args], {
      encoding: "utf8", timeout: 15000, env: { ...process.env, HUOHUA_HOME: dir, ...env },
    });
    if (result.error) throw result.error;
    return result;
  }
  function status(args, expected, env) {
    const result = run(args, env);
    assert.equal(result.status, expected, [args, result.stdout, result.stderr].join("\n"));
    return result;
  }
  function parseRunDetails(stdout) {
    const lines = stdout.split("\n");
    const idx = lines.findIndex((l) => /^续火花: sent \d+, skipped \d+, failed \d+/.test(l));
    assert.notEqual(idx, -1, `missing summary line in:\n${stdout}`);
    const m = lines[idx].match(/^续火花: sent (\d+), skipped (\d+), failed (\d+)(?:, not tried (\d+))?/);
    const detailsLine = lines[idx + 1] || "";
    assert.ok(detailsLine.startsWith("续火花详情: "), `missing details line after summary in:\n${stdout}`);
    const details = JSON.parse(detailsLine.slice("续火花详情: ".length));
    assert.equal(details.skipped.length, Number(m[2]), `skipped length mismatch: ${detailsLine}`);
    assert.equal(details.failed.length, Number(m[3]), `failed length mismatch: ${detailsLine}`);
    assert.equal(details.untried.length, Number(m[4] || 0), `untried length mismatch: ${detailsLine}`);
    return details;
  }
  try {
    fs.writeFileSync(state, "{broken");
    status(["--mark-sent", "Sample"], 2);
    assert.equal(fs.readFileSync(state, "utf8"), "{broken");
    fs.unlinkSync(state);
    status(["--mark-sent", "Old"], 0);
    const before = fs.readFileSync(state, "utf8");
    status(["--mark-sent", "New"], 9, { INTERRUPT_WRITE: "1" });
    assert.equal(fs.readFileSync(state, "utf8"), before);

    const list = path.join(dir, "list.json");
    const appScheduled = ["--run", "--scheduled", "--require-list"];
    for (const saved of [undefined, { names: [], scheduled: true }, { names: ["Sample"], scheduled: false }]) {
      if (saved) fs.writeFileSync(list, JSON.stringify(saved));
      const paused = run(appScheduled);
      assert.equal(paused.status, 0);
      assert.match(paused.stdout, /定时发送已暂停/);
      assert.equal(fs.existsSync(browser), false);
      assert.equal(fs.readFileSync(state, "utf8"), before);
    }
    fs.writeFileSync(path.join(dir, "list.json"), JSON.stringify({ names: ["Sample"], scheduled: true }));
    const scheduleTime = path.join(dir, "schedule-time");
    fs.writeFileSync(scheduleTime, "23:59");
    const tooEarly = status(appScheduled, 0, { BEIJING_TEST_TIME: "2026-12-04T15:58:00Z" });
    assert.equal(tooEarly.stdout, "");
    assert.equal(fs.existsSync(browser), false);
    assert.equal(fs.readFileSync(state, "utf8"), before);
    fs.unlinkSync(scheduleTime);

    const fd = fs.openSync(path.join(dir, "run.lock"), "a");
    try {
      cp.execFileSync("/usr/bin/lockf", ["-t", "0", "3"], { stdio: ["ignore", "ignore", "ignore", fd] });
      status(["--run", "--scheduled"], 0);
      status(["--run"], 75);
      status(["--mark-sent", "Sample"], 75);
      assert.equal(fs.readFileSync(state, "utf8"), before);
      assert.equal(fs.existsSync(browser), false);
    } finally { fs.closeSync(fd); }

    status(["--dry-run"], 2, { SCAN_REFUSED: "1" });
    const dryRun = status(["--dry-run"], 0);
    assert.equal(dryRun.stdout.includes("续火花详情:"), false);
    assert.equal(fs.readFileSync(state, "utf8"), before);
    const dupOnly = status(["--run"], 0, { DUPLICATE: "1" });
    assert.deepEqual(parseRunDetails(dupOnly.stdout), {
      failed: [],
      skipped: [{ name: "Sample", reason: "duplicate" }],
      untried: [],
    });
    assert.equal(fs.existsSync(clicks), false);
    status(["--run"], 9, { STOP_AT_CLICK: "1" });
    const probes = fs.statSync(browser).size;
    const retry = run(["--run"]);
    assert.match(retry.stdout + retry.stderr, /待核实|uncertain/i);
    assert.deepEqual(parseRunDetails(retry.stdout), {
      failed: [],
      skipped: [{ name: "Sample", reason: "pending" }],
      untried: [],
    });
    assert.equal(fs.statSync(browser).size, probes);
    assert.equal(fs.readFileSync(clicks, "utf8"), "click\n");

    status(["--mark-sent", "Sample"], 0);
    const skipped = run(["--run"]);
    assert.equal(skipped.status, 0);
    assert.match(skipped.stdout, /sent 0, skipped 1, failed 0/);
    assert.deepEqual(parseRunDetails(skipped.stdout), {
      failed: [],
      skipped: [{ name: "Sample", reason: "sent_today" }],
      untried: [],
    });
    assert.equal(fs.statSync(browser).size, probes);
    fs.writeFileSync(state, JSON.stringify({ date: "2020-01-01", sent: {} }));
    const sentRun = status(["--run"], 0);
    assert.deepEqual(parseRunDetails(sentRun.stdout), { failed: [], skipped: [], untried: [] });
    assert.equal(fs.readFileSync(clicks, "utf8"), "click\nclick\n");
    assert.ok(JSON.parse(fs.readFileSync(state)).sent["Sample|"]);

    fs.writeFileSync(list, JSON.stringify({ names: ["Dup", "Sample"], scheduled: true }));
    fs.writeFileSync(state, JSON.stringify({ date: "2020-01-01", sent: {} }));
    const failAndDup = status(["--run"], 1, { EXTRA_DUP: "1", FAIL_EMOJI: "NO_ITEM" });
    assert.deepEqual(parseRunDetails(failAndDup.stdout), {
      failed: [{ name: "Sample", reason: "emoji item: NO_ITEM" }],
      skipped: [{ name: "Dup", reason: "duplicate" }],
      untried: [],
    });

    fs.writeFileSync(list, JSON.stringify({ names: ["Sample"], scheduled: true }));
    fs.writeFileSync(state, JSON.stringify({ date: "2020-01-01", sent: {} }));
    status(appScheduled, 2, { REMOVE_LIST_DURING_SCAN: "1" });
    assert.equal(fs.existsSync(list), false);
    assert.equal(fs.readFileSync(clicks, "utf8"), "click\nclick\n");
    const avatar = "https://example.invalid/fixture.png";
    fs.writeFileSync(list, JSON.stringify({ names: ["Sample"], scheduled: true }));
    fs.writeFileSync(state, JSON.stringify({ date: "2020-01-01", sent: {} }));
    status(["--run"], 0, { SAMPLE_AVATAR: avatar });
    assert.equal(JSON.parse(fs.readFileSync(list)).identities.Sample, avatar);
    let scans = fs.readFileSync(path.join(dir, "scans"), "utf8");
    const previousClicks = fs.readFileSync(clicks, "utf8");
    fs.writeFileSync(state, JSON.stringify({ date: "2020-01-01", sent: {} }));
    // A mismatch tries one rescan; when that scan fails the chat stays failed with no click.
    const changed = status(["--run"], 1, { AVATAR_CHANGED: "1", SCAN_REFUSED: "1" });
    assert.match(changed.stdout, /refresh the saved list/);
    assert.equal(fs.readFileSync(clicks, "utf8"), previousClicks);
    assert.equal(fs.readFileSync(path.join(dir, "scans"), "utf8"), scans + "scan\n");
    assert.equal(JSON.parse(fs.readFileSync(list)).identities.Sample, avatar);
    scans += "scan\n";

    fs.writeFileSync(scheduleTime, "23:59");
    const atTime = { BEIJING_TEST_TIME: "2026-12-04T15:59:00Z", SCAN_REFUSED: "1" };
    status(appScheduled, 0, atTime);
    assert.equal(fs.readFileSync(clicks, "utf8"), previousClicks + "click\n");
    assert.equal(JSON.parse(fs.readFileSync(state)).date, "2026-12-04");
    status(appScheduled, 0, atTime);
    status(appScheduled, 0, { BEIJING_TEST_TIME: "2026-12-04T16:00:00Z" });
    assert.equal(fs.readFileSync(clicks, "utf8"), previousClicks + "click\n");
    assert.equal(fs.readFileSync(path.join(dir, "scans"), "utf8"), scans);
    fs.unlinkSync(scheduleTime);

    // Switched to an avatar another chat shares (Douyin default): still sent, and the cached
    // identity is cleared so later days take the full scan instead of failing and rescanning.
    fs.writeFileSync(state, JSON.stringify({ date: "2020-01-01", sent: {} }));
    const shared = "https://example.invalid/default.png";
    const sharedRun = status(["--run"], 0, { AVATAR_CHANGED: "1", SAMPLE_AVATAR: shared, OLD_FRIEND_AVATAR: shared });
    assert.deepEqual(parseRunDetails(sharedRun.stdout).failed, []);
    assert.equal(JSON.parse(fs.readFileSync(list)).identities.Sample, null);
    scans += "scan\n";
    fs.writeFileSync(list, JSON.stringify({ names: ["Sample"], scheduled: true, identities: { Sample: avatar } }));

    // A friend's changed avatar: one rescan saves the new avatar and the chat is still sent today.
    fs.writeFileSync(state, JSON.stringify({ date: "2020-01-01", sent: {} }));
    const clicksBeforeRescan = fs.readFileSync(clicks, "utf8");
    const newAvatar = "https://example.invalid/new.png";
    const rescued = status(["--run"], 0, { AVATAR_CHANGED: "1", SAMPLE_AVATAR: newAvatar });
    assert.deepEqual(parseRunDetails(rescued.stdout), { failed: [], skipped: [], untried: [] });
    assert.equal(fs.readFileSync(clicks, "utf8"), clicksBeforeRescan + "click\n");
    assert.equal(fs.readFileSync(path.join(dir, "scans"), "utf8"), scans + "scan\n");
    assert.equal(JSON.parse(fs.readFileSync(list)).identities.Sample, newAvatar);

    // Fast path follows today's screen order, not the saved list's order; a saved friend the
    // walk never reaches is a failure, not silently dropped.
    const fixed = (key) => `https://p11.douyinpic.com/img/aweme-avatar/${key}~c5_168x168.webp`;
    fs.writeFileSync(list, JSON.stringify({
      names: ["Alpha", "Beta", "Gamma"], scheduled: true,
      identities: { Alpha: fixed("a"), Beta: fixed("b"), Gamma: fixed("g") },
    }));
    const walkRun = (args, code, env, sent = {}) => {
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
      fs.writeFileSync(state, JSON.stringify({ date: Object.keys(sent).length ? today : "2020-01-01", sent }));
      for (const f of ["sent-order", "tops"]) fs.writeFileSync(path.join(dir, f), "");
      const result = status(args, code, env);
      return {
        details: parseRunDetails(result.stdout),
        order: fs.readFileSync(path.join(dir, "sent-order"), "utf8"),
        tops: fs.readFileSync(path.join(dir, "tops"), "utf8"),
      };
    };
    const scansBeforeWalk = fs.readFileSync(path.join(dir, "scans"), "utf8");
    // Starts at the top; a second pass from the top still misses Beta, so Beta fails.
    let walked = walkRun(["--run"], 1, { SCREEN_ORDER: "Gamma,Other,Alpha" });
    assert.equal(walked.order, "Gamma\nAlpha\n");
    assert.equal(walked.tops, "top\ntop\n");
    assert.deepEqual(walked.details.failed, [{ name: "Beta", reason: "not found in the chat list" }]);
    assert.equal(fs.readFileSync(path.join(dir, "scans"), "utf8"), scansBeforeWalk);
    // A chat that jumped above the walk (new message mid-run) is caught by the second pass.
    walked = walkRun(["--run"], 0, { SCREEN_ORDER: "Gamma", SCREEN_ORDER_AFTER_WRAP: "Beta,Alpha" });
    assert.equal(walked.order, "Gamma\nBeta\nAlpha\n");
    // Already sent today: reported as skipped, not walked to.
    walked = walkRun(["--run"], 0, { SCREEN_ORDER: "Gamma,Beta" }, { [`Alpha|${fixed("a")}`]: "2020-01-01T00:00:00Z" });
    assert.equal(walked.order, "Gamma\nBeta\n");
    assert.deepEqual(walked.details.skipped, [{ name: "Alpha", reason: "sent_today" }]);
    // A row the walk found but that moved before the click gets one attempt, not a list walk.
    fs.writeFileSync(path.join(dir, "row-tries"), "");
    fs.writeFileSync(path.join(dir, "scrolls"), "");
    walked = walkRun(["--run"], 1, { SCREEN_ORDER: "Beta", FAIL_CHAT: "Beta", SCROLL_PAGES: "3" });
    assert.equal(fs.readFileSync(path.join(dir, "row-tries"), "utf8"), "try\n");
    assert.equal(fs.readFileSync(path.join(dir, "scrolls"), "utf8"), "", "a missed click must not scroll the walk on");
    assert.deepEqual(walked.details.failed.map((f) => f.name), ["Beta", "Alpha", "Gamma"]);
    // Chrome slow to come forward (startup check plus the walk's first raise both miss):
    // the second, longer raise succeeds and the run goes on.
    walked = walkRun(["--run"], 0, { NO_FOCUS_FIRST: "4" });
    assert.equal(walked.order, "Alpha\nBeta\nGamma\n");
    // Page without focus: everyone left is not tried (exit 2), not failed.
    walked = walkRun(["--run"], 2, { NO_FOCUS: "1" });
    assert.equal(walked.order, "");
    assert.deepEqual(walked.details.failed, []);
    assert.deepEqual(walked.details.untried, ["Alpha", "Beta", "Gamma"]);

    // Schedule turned off during the rescan: the retry stops, but the failure stays recorded.
    fs.writeFileSync(list, JSON.stringify({ names: ["Sample"], scheduled: true, identities: { Sample: avatar } }));
    fs.writeFileSync(state, JSON.stringify({ date: "2020-01-01", sent: {} }));
    const clicksBeforeCut = fs.readFileSync(clicks, "utf8");
    const cut = status(appScheduled, 1, { AVATAR_CHANGED: "1", SAMPLE_AVATAR: newAvatar, SCHEDULE_OFF_DURING_SCAN: "1" });
    assert.deepEqual(parseRunDetails(cut.stdout).failed.map((f) => f.name), ["Sample"]);
    assert.equal(fs.readFileSync(clicks, "utf8"), clicksBeforeCut);
    assert.notEqual(JSON.parse(fs.readFileSync(state)).done, true);

    // 1. Legacy list with unseen friend must not persist all-null identities or skip next day.
    fs.writeFileSync(list, JSON.stringify({ names: ["OldFriend"], scheduled: true }));
    fs.writeFileSync(state, JSON.stringify({ date: "2020-01-01", sent: {} }));
    const clicksBeforeLegacy = fs.readFileSync(clicks, "utf8");
    const legacyRun1 = status(["--run"], 0, { SAMPLE_AVATAR: avatar });
    assert.deepEqual(parseRunDetails(legacyRun1.stdout), { failed: [], skipped: [], untried: [] });
    assert.equal(fs.readFileSync(clicks, "utf8"), clicksBeforeLegacy + "click\n");
    assert.equal(JSON.parse(fs.readFileSync(list)).identities, undefined);
    assert.ok(JSON.parse(fs.readFileSync(state)).sent["OldFriend|"]);

    fs.writeFileSync(state, JSON.stringify({ date: "2020-01-02", sent: {} }));
    const legacyRun2 = status(["--run"], 0, { SAMPLE_AVATAR: avatar });
    assert.deepEqual(parseRunDetails(legacyRun2.stdout), { failed: [], skipped: [], untried: [] });
    assert.equal(legacyRun2.stdout.includes("refresh_list"), false);
    assert.equal(fs.readFileSync(clicks, "utf8"), clicksBeforeLegacy + "click\nclick\n");
    assert.equal(JSON.parse(fs.readFileSync(list)).identities, undefined);
    assert.ok(JSON.parse(fs.readFileSync(state)).sent["OldFriend|"]);

    // 2. Mixed identities fall back to scan, send to null-identity targets, preserve known avatars,
    // and backfill newly seen avatars so subsequent runs skip scanning.
    const oldFriendAvatar = "https://example.invalid/old-friend.png";
    fs.writeFileSync(list, JSON.stringify({
      names: ["Sample", "OldFriend"],
      scheduled: true,
      identities: { Sample: avatar, OldFriend: null },
    }));
    fs.writeFileSync(state, JSON.stringify({ date: "2020-01-01", sent: {} }));
    const clicksBeforeMixed = fs.readFileSync(clicks, "utf8");
    const scansBeforeMixed = fs.readFileSync(path.join(dir, "scans"), "utf8");
    const mixedRun1 = status(["--run"], 0, { SAMPLE_AVATAR: avatar });
    assert.deepEqual(parseRunDetails(mixedRun1.stdout), { failed: [], skipped: [], untried: [] });
    assert.equal(fs.readFileSync(clicks, "utf8"), clicksBeforeMixed + "click\nclick\n");
    assert.equal(fs.readFileSync(path.join(dir, "scans"), "utf8"), scansBeforeMixed + "scan\n");
    assert.deepEqual(JSON.parse(fs.readFileSync(list)).identities, { Sample: avatar, OldFriend: null });
    assert.ok(JSON.parse(fs.readFileSync(state)).sent["OldFriend|"]);

    fs.writeFileSync(state, JSON.stringify({ date: "2020-01-02", sent: {} }));
    const mixedRun2 = status(["--run"], 0, { HIDE_SAMPLE: "1", OLD_FRIEND_AVATAR: oldFriendAvatar });
    assert.deepEqual(parseRunDetails(mixedRun2.stdout), { failed: [], skipped: [], untried: [] });
    assert.equal(fs.readFileSync(clicks, "utf8"), clicksBeforeMixed + "click\n".repeat(4));
    const scansAfterBackfill = fs.readFileSync(path.join(dir, "scans"), "utf8");
    assert.equal(scansAfterBackfill, scansBeforeMixed + "scan\nscan\n");
    assert.deepEqual(JSON.parse(fs.readFileSync(list)).identities, { Sample: avatar, OldFriend: oldFriendAvatar });

    fs.writeFileSync(state, JSON.stringify({ date: "2020-01-03", sent: {} }));
    const mixedRun3 = status(["--run"], 0, { SCAN_REFUSED: "1" });
    assert.deepEqual(parseRunDetails(mixedRun3.stdout), { failed: [], skipped: [], untried: [] });
    assert.equal(fs.readFileSync(clicks, "utf8"), clicksBeforeMixed + "click\n".repeat(6));
    assert.equal(fs.readFileSync(path.join(dir, "scans"), "utf8"), scansAfterBackfill);
    const mixedRun3Sent = JSON.parse(fs.readFileSync(state)).sent;
    assert.ok(mixedRun3Sent[`Sample|${avatar}`]);
    assert.ok(mixedRun3Sent[`OldFriend|${oldFriendAvatar}`]);

    // Scheduled same-day retry & send-boundary checks (with temporary state dir).
    const sched = ["--run", "--scheduled"];
    const day1 = "2026-12-04T15:50:00Z"; // 2026-12-04 23:50 Beijing
    const day2 = "2026-12-04T16:00:00Z"; // 2026-12-05 00:00 Beijing
    const browserProbes = () => (fs.existsSync(browser) ? fs.readFileSync(browser, "utf8").split("\n").filter(Boolean).length : 0);
    const clickCount = () => (fs.existsSync(clicks) ? fs.readFileSync(clicks, "utf8").split("\n").filter(Boolean).length : 0);
    const resetDay = (date = "2026-12-04") => {
      fs.writeFileSync(list, JSON.stringify({ names: ["Sample"], scheduled: true }));
      fs.writeFileSync(state, JSON.stringify({ date, sent: {} }));
    };

    // Row 1: fail before any click (scan/page not ready) -> second check same Beijing day retries.
    // Repeated failures notify once per day; the eventual success notifies again.
    const noteCount = () => (fs.existsSync(path.join(dir, "notes")) ? fs.readFileSync(path.join(dir, "notes"), "utf8").split("\n").filter(Boolean).length : 0);
    resetDay();
    const clicksR1 = clickCount();
    const notesR1 = noteCount();
    status(sched, 2, { BEIJING_TEST_TIME: day1, SCAN_REFUSED: "1" });
    status(sched, 2, { BEIJING_TEST_TIME: day1, SCAN_REFUSED: "1" });
    assert.equal(noteCount(), notesR1 + 1);
    assert.equal(clickCount(), clicksR1);
    assert.equal(JSON.parse(fs.readFileSync(state)).done, undefined);
    status(sched, 0, { BEIJING_TEST_TIME: day1 });
    assert.equal(noteCount(), notesR1 + 2);
    assert.equal(clickCount(), clicksR1 + 1);
    assert.equal(JSON.parse(fs.readFileSync(state)).done, true);

    // A pending name left by a killed manual run ends today's scheduled checks.
    fs.writeFileSync(list, JSON.stringify({ names: ["Sample"], scheduled: true }));
    fs.writeFileSync(state, JSON.stringify({ date: "2026-12-04", sent: {}, pending: ["Sample"] }));
    status(sched, 1, { BEIJING_TEST_TIME: day1 });
    assert.equal(JSON.parse(fs.readFileSync(state)).done, true);
    const probesPending = browserProbes();
    status(sched, 0, { BEIJING_TEST_TIME: day1 });
    assert.equal(browserProbes(), probesPending);

    // Row 2: first click returns explicit NO_ITEM / NO_IMAGE / CHAT_CHANGED -> second check same Beijing day retries.
    for (const reason of ["NO_ITEM", "NO_IMAGE", "CHAT_CHANGED"]) {
      resetDay();
      const clicksR2 = clickCount();
      status(sched, 1, { BEIJING_TEST_TIME: day1, FAIL_EMOJI: reason });
      assert.equal(clickCount(), clicksR2);
      assert.equal(JSON.parse(fs.readFileSync(state)).done, undefined);
      status(sched, 0, { BEIJING_TEST_TIME: day1 });
      assert.equal(clickCount(), clicksR2 + 1);
      assert.equal(JSON.parse(fs.readFileSync(state)).done, true);
    }

    // Row 3: click outcome lost (killed at click or unknown click return) -> second check same Beijing day skipped.
    resetDay();
    const clicksR3 = clickCount();
    status(sched, 9, { BEIJING_TEST_TIME: day1, STOP_AT_CLICK: "1" });
    assert.equal(clickCount(), clicksR3 + 1);
    assert.equal(JSON.parse(fs.readFileSync(state)).done, true);
    const probesR3 = browserProbes();
    status(sched, 0, { BEIJING_TEST_TIME: day1 });
    assert.equal(browserProbes(), probesR3);
    assert.equal(clickCount(), clicksR3 + 1);

    resetDay();
    const clicksR3b = clickCount();
    status(sched, 1, { BEIJING_TEST_TIME: day1, FAIL_EMOJI: "UNKNOWN_RETURN" });
    assert.equal(clickCount(), clicksR3b);
    assert.equal(JSON.parse(fs.readFileSync(state)).done, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(state)).pending, ["Sample"]);
    const probesR3b = browserProbes();
    status(sched, 0, { BEIJING_TEST_TIME: day1 });
    assert.equal(browserProbes(), probesR3b);
    assert.equal(clickCount(), clicksR3b);

    // Row 4: first friend sent, second failed (pre-click or NO_ITEM) -> second check same Beijing day skipped.
    for (const failEnv of [{ FAIL_CHAT: "OldFriend" }, { FAIL_EMOJI_ON_CHAT: "OldFriend", FAIL_EMOJI: "NO_ITEM" }]) {
      fs.writeFileSync(list, JSON.stringify({ names: ["Sample", "OldFriend"], scheduled: true }));
      fs.writeFileSync(state, JSON.stringify({ date: "2026-12-04", sent: {} }));
      const clicksR4 = clickCount();
      status(sched, 1, { BEIJING_TEST_TIME: day1, OLD_FRIEND_AVATAR: "", ...failEnv });
      assert.equal(clickCount(), clicksR4 + 1);
      assert.equal(JSON.parse(fs.readFileSync(state)).done, true);
      const probesR4 = browserProbes();
      status(sched, 0, { BEIJING_TEST_TIME: day1, OLD_FRIEND_AVATAR: "" });
      assert.equal(browserProbes(), probesR4);
      assert.equal(clickCount(), clicksR4 + 1);
    }

    // Row 5a: scan ok, zero targets (duplicate-only saved list, and legacy scan with no gray/reigniting targets) -> second check same Beijing day skipped.
    resetDay();
    const clicksR5a = clickCount();
    status(sched, 0, { BEIJING_TEST_TIME: day1, DUPLICATE: "1" });
    assert.equal(clickCount(), clicksR5a);
    assert.equal(JSON.parse(fs.readFileSync(state)).done, true);
    const probesR5a = browserProbes();
    status(sched, 0, { BEIJING_TEST_TIME: day1 });
    assert.equal(browserProbes(), probesR5a);
    assert.equal(clickCount(), clicksR5a);

    fs.rmSync(list, { force: true });
    fs.writeFileSync(state, JSON.stringify({ date: "2026-12-04", sent: {} }));
    status(sched, 0, { BEIJING_TEST_TIME: day1, HIDE_SAMPLE: "1" });
    assert.equal(clickCount(), clicksR5a);
    assert.equal(JSON.parse(fs.readFileSync(state)).done, true);
    const probesR5Legacy = browserProbes();
    status(sched, 0, { BEIJING_TEST_TIME: day1 });
    assert.equal(browserProbes(), probesR5Legacy);
    assert.equal(clickCount(), clicksR5a);

    // A partial legacy scan with no targets may have missed chats: retry later.
    fs.writeFileSync(state, JSON.stringify({ date: "2026-12-04", sent: {} }));
    status(sched, 0, { BEIJING_TEST_TIME: day1, HIDE_SAMPLE: "1", SCAN_PARTIAL: "1" });
    assert.equal(JSON.parse(fs.readFileSync(state)).done, undefined);

    // Row 5b: all targets already sent today -> second check same Beijing day skipped.
    fs.writeFileSync(list, JSON.stringify({ names: ["Sample"], scheduled: true }));
    fs.writeFileSync(state, JSON.stringify({ date: "2026-12-04", sent: { "Sample|": "2026-12-04T01:00:00Z" } }));
    const clicksR5b = clickCount();
    status(sched, 0, { BEIJING_TEST_TIME: day1 });
    assert.equal(clickCount(), clicksR5b);
    assert.equal(JSON.parse(fs.readFileSync(state)).done, true);
    const probesR5b = browserProbes();
    status(sched, 0, { BEIJING_TEST_TIME: day1 });
    assert.equal(browserProbes(), probesR5b);
    assert.equal(clickCount(), clicksR5b);

    // Extra 1: day-mark save fails -> aborts with zero clicks, and subsequent check still retries.
    fs.writeFileSync(list, JSON.stringify({ names: ["Sample", "OldFriend"], scheduled: true }));
    fs.writeFileSync(state, JSON.stringify({ date: "2026-12-04", sent: {} }));
    const clicksSaveFail = clickCount();
    status(sched, 2, { BEIJING_TEST_TIME: day1, OLD_FRIEND_AVATAR: "", FAIL_DONE_SAVE: "1" });
    assert.equal(clickCount(), clicksSaveFail);
    assert.equal(JSON.parse(fs.readFileSync(state)).done, undefined);
    status(sched, 0, { BEIJING_TEST_TIME: day1, OLD_FRIEND_AVATAR: "" });
    assert.equal(clickCount(), clicksSaveFail + 2);

    // --only sends one name and must not end the day for the rest of the list.
    fs.writeFileSync(list, JSON.stringify({ names: ["Sample", "OldFriend"], scheduled: true }));
    fs.writeFileSync(state, JSON.stringify({ date: "2026-12-04", sent: {} }));
    const clicksOnly = clickCount();
    status(["--run", "--only", "Sample"], 0, { BEIJING_TEST_TIME: day1, OLD_FRIEND_AVATAR: "" });
    assert.equal(clickCount(), clicksOnly + 1);
    assert.equal(JSON.parse(fs.readFileSync(state)).done, undefined);
    status(["--run", "--only", "Sample"], 0, { BEIJING_TEST_TIME: day1, OLD_FRIEND_AVATAR: "" });
    assert.equal(clickCount(), clicksOnly + 1);
    assert.equal(JSON.parse(fs.readFileSync(state)).done, undefined);
    status(sched, 0, { BEIJING_TEST_TIME: day1, OLD_FRIEND_AVATAR: "" });
    assert.equal(clickCount(), clicksOnly + 2);
    assert.equal(JSON.parse(fs.readFileSync(state)).done, true);

    // Extra 2: new Beijing day -> new scheduled run allowed even after previous day done.
    const probesRollover = browserProbes();
    status(sched, 0, { BEIJING_TEST_TIME: day1 });
    assert.equal(browserProbes(), probesRollover);
    const clicksRollover = clickCount();
    status(sched, 0, { BEIJING_TEST_TIME: day2, OLD_FRIEND_AVATAR: "" });
    assert.equal(clickCount(), clicksRollover + 2);
    assert.equal(JSON.parse(fs.readFileSync(state)).date, "2026-12-05");

    console.log("passed: cached identity reuse and mismatch, unseen legacy fallback, mixed identity backfill, Beijing time gate, no duplicate send, Beijing midnight");
    console.log("passed: App schedule guards, skipped-run summary, corrupt state, interrupted write, overlapping runs, duplicate names, interrupted click, same-day retry and day rollover");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

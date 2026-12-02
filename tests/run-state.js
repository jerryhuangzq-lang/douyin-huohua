"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cp = require("node:child_process");

// The CLI runs in a child process with this file preloaded. Only lockf is real.
if (require.main !== module) {
  const exec = cp.execFileSync;
  const dir = process.env.HUOHUA_HOME;
  cp.execFileSync = (cmd, args, options) => {
    if (cmd === "/usr/bin/lockf") return exec(cmd, args, options);
    if (cmd !== "osascript") throw new Error("Unexpected external command: " + cmd);
    if (args[0] === "-e") return "";
    fs.appendFileSync(path.join(dir, "browser"), "probe\n");
    const js = args[2];
    if (js.includes("location.href")) return "https://www.douyin.com/chat";
    if (js.includes("imgBox.click()")) {
      if (process.env.FAIL_EMOJI) return process.env.FAIL_EMOJI;
      fs.appendFileSync(path.join(dir, "clicks"), "click\n");
      if (process.env.STOP_AT_CLICK) process.exit(9);
      return "CLICKED";
    }
    if (js.includes("return 'STARTED'")) return process.env.SCAN_REFUSED ? "NO_ITEMS" : "STARTED";
    if (js === require("../scripts/lib/chrome").JS_SCAN_RESULT) {
      if (process.env.REMOVE_LIST_DURING_SCAN) fs.unlinkSync(path.join(dir, "list.json"));
      const items = [{ name: "Sample", avatarSrc: "", text: "", iconSrc: "" }];
      if (process.env.EXTRA_DUP) items.unshift({ name: "Dup", avatarSrc: "", text: "", iconSrc: "" });
      const ambiguous = [];
      if (process.env.DUPLICATE) ambiguous.push("Sample");
      if (process.env.EXTRA_DUP) ambiguous.push("Dup");
      return JSON.stringify({ items, partial: false, ambiguous });
    }
    if (js.includes("matches.length!==1")) return "CLICKED";
    if (js.includes("[document.title,")) return '["Sample",true]';
    if (js.includes("return document.title")) return "Sample";
    if (js.includes("document.hasFocus()")) return "Y";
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
    console.log("passed: App schedule guards, skipped-run summary, corrupt state, interrupted write, overlapping runs, duplicate names, interrupted click, same-day retry and day rollover");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

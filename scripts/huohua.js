#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const {
  ROOT,
  LOG_FILE,
  LIST_FILE,
  validateConfig,
  migrateLegacyState,
  withRunLock,
  log,
  keyOf,
  sentNames,
  dayKey,
  loadState,
  saveState,
  clearPending,
  takeScheduledSlot,
  releaseScheduledSlot,
  isScheduledTimeDue,
  parseList,
  loadList,
  saveList,
} = require("./lib/state");

const {
  CFG,
  PICK_DAYS,
  NO_FOCUS_LIMIT,
  notify,
  runJs,
  jsSetSearch,
  ageDays,
  withinPickWindow,
  ensureReady,
  ensureMessagesReady,
  returnToList,
  normalizeTitle,
  titleMatches,
  focusTabByUrl,
  openUrlInChrome,
  sendTo,
  avatarId,
  walkDue,
} = require("./lib/chrome");

function classify(item) {
  const gray = String(item.iconSrc || "").includes(CFG.grayToken);
  const reignite = String(item.text || "").includes(CFG.reigniteToken);
  return { gray, reignite, need: gray || reignite };
}

function ambiguousNames(items, ambiguous = []) {
  const result = new Set(ambiguous);
  const byNorm = new Map();
  for (const { name } of items) {
    const norm = normalizeTitle(name);
    const prev = byNorm.get(norm);
    if (prev !== undefined) {
      result.add(prev);
      result.add(name);
    } else {
      byNorm.set(norm, name);
    }
  }
  return result;
}

// First pick: chats that have any flame or are 重燃中. Later picks: the saved list.
function defaultPicked(item, saved) {
  if (saved) return saved.has(item.name);
  return Boolean(item.iconSrc) || classify(item).reignite;
}

// "3 5-7" toggles rows 3,5,6,7 (1-based); "a" = all, "n" = none. Returns false on bad input.
function applyPickInput(picked, input) {
  const s = input.trim().toLowerCase();
  if (s === "a" || s === "n") {
    picked.fill(s === "a");
    return true;
  }
  const idx = [];
  for (const tok of s.split(/[\s,，]+/).filter(Boolean)) {
    const m = tok.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) return false;
    const lo = +m[1];
    const hi = m[2] ? +m[2] : lo;
    if (lo < 1 || hi > picked.length || lo > hi) return false;
    for (let i = lo; i <= hi; i++) idx.push(i - 1);
  }
  for (const i of idx) picked[i] = !picked[i];
  return true;
}

function flameLabel(item) {
  const c = classify(item);
  if (c.reignite) return "重燃中";
  if (c.gray) return "灰火花";
  return item.iconSrc ? "火花" : "无";
}

async function pick() {
  if (!process.stdin.isTTY) throw new Error("The picker requires an interactive terminal");
  const scan = await withRunLock(() => ensureReady(true));
  const preferences = loadList();
  const { rows, partial, preserved, scheduled: initialMode } = pickerModel(scan, preferences);
  if (partial) console.log("扫描达到 5 分钟上限。未扫到的选择会保留。");
  let scheduled = initialMode;
  const picked = rows.map((row) => row.checked);
  const rl = require("readline").createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) =>
    new Promise((resolve) => {
      const closed = () => resolve(null);
      rl.once("close", closed);
      rl.question(q, (reply) => {
        rl.removeListener("close", closed);
        resolve(reply.trim().toLowerCase());
      });
    });
  try {
    for (;;) {
      console.log("");
      rows.forEach((it, i) => {
        const dup = it.disabled ? "  ⚠ 同名，已跳过" : "";
        const unknownDate = it.unknownDate ? "，日期未知" : "";
        console.log(`${String(i + 1).padStart(3)}. [${picked[i] ? "x" : " "}] ${it.name}  (${it.flame}${unknownDate})${dup}`);
      });
      console.log(`\n已勾选 ${picked.filter(Boolean).length}/${rows.length} · 发送模式：${scheduled ? "定时" : "手动"}`);
      const ans = await ask("编号切换，a 全选，n 全不选，m 切换发送模式，回车保存，q 放弃: ");
      if (ans === null || ans === "q") {
        console.log("未保存");
        return;
      }
      if (ans === "") break;
      if (ans === "m") {
        scheduled = !scheduled;
        continue;
      }
      if (!applyPickInput(picked, ans)) console.log("看不懂这个输入，再来一次");
      rows.forEach(({ disabled }, i) => {
        if (disabled) picked[i] = false;
      });
    }
  } finally {
    rl.close();
  }
  const names = new Set([...rows.filter((_, i) => picked[i]).map((row) => row.name), ...preserved]);
  await withRunLock(() => saveList(names, scheduled, identitiesForSelection(names, scan, preferences?.identities)));
  console.log(`已保存 ${names.size} 个会话，发送模式：${scheduled ? "定时" : "手动"}`);
}

function pickerRequestAllowed({ address, host, origin, token }, port, expectedToken) {
  const localHost = `127.0.0.1:${port}`;
  if (address !== "127.0.0.1" || host !== localHost) return false;
  if (origin !== undefined && origin !== `http://${localHost}`) return false;
  if (expectedToken === undefined) return true;
  if (typeof token !== "string") return false;
  const actual = Buffer.from(token);
  const expected = Buffer.from(expectedToken);
  return actual.length === expected.length && require("node:crypto").timingSafeEqual(actual, expected);
}

function pickerModel({ items, partial, ambiguous }, preferences) {
  const saved = preferences?.names;
  const duplicates = ambiguousNames(items, ambiguous);
  const rows = items.map((item) => ({
    name: item.name,
    flame: flameLabel(item),
    unknownDate: item.age === null,
    disabled: duplicates.has(item.name),
    checked: !duplicates.has(item.name) && defaultPicked(item, saved),
  }));
  const seen = new Set(items.map(({ name }) => name));
  const preserved = partial && saved ? [...saved].filter((name) => !seen.has(name) && !duplicates.has(name)) : [];
  return { rows, partial, preserved, scheduled: preferences?.scheduled ?? false };
}

function identitiesForSelection(names, scan, previous) {
  const duplicates = ambiguousNames(scan.items, scan.ambiguous);
  const avatars = new Map(scan.items.map(({ name, avatarSrc }) => [name, avatarSrc]));
  // An avatar several chats share (Douyin's default one) cannot tell a same-name stranger
  // apart, so such friends are never reused and always go through the full scan.
  const keyCount = new Map();
  for (const { avatarSrc } of scan.items) {
    if (avatarSrc) keyCount.set(avatarId(avatarSrc), (keyCount.get(avatarId(avatarSrc)) || 0) + 1);
  }
  return new Map([...names].map((name) => {
    if (duplicates.has(name)) return [name, null];
    const avatar = scan.partial
      ? previous?.get(name)
      : (avatars.has(name) ? avatars.get(name) : previous?.get(name));
    if (avatar && keyCount.get(avatarId(avatar)) > 1) return [name, null];
    return [name, avatar || null];
  }));
}

function saveScannedIdentities(list, scan) {
  const nextIdentities = identitiesForSelection(list.names, scan, list.identities);
  const hasVerified = [...nextIdentities.values()].some(Boolean);
  const changed = !list.identities
    || nextIdentities.size !== list.identities.size
    || [...nextIdentities].some(([name, avatar]) => list.identities.get(name) !== avatar);
  // A legacy list gains identities only once one is verified; a cached one is always refreshed,
  // or an avatar that became shared would fail and rescan every day.
  if (!changed || (!hasVerified && !list.identities)) return;
  const current = loadList();
  if (current?.names.size === list.names.size && [...list.names].every((name) => current.names.has(name))
      && current.scheduled === list.scheduled) {
    saveList(list.names, list.scheduled, nextIdentities);
  }
}

// Targets whose saved avatar no longer matched, re-identified by a full scan. Names not seen
// with an avatar in the 92-day window stay failed rather than being opened unverified.
async function rescanTargets(names, list, only) {
  try {
    log(`rescan: ${names.length} saved avatar(s) no longer match`);
    const scan = await ensureReady(true);
    if (scan.partial) throw new Error("rescan did not reach the end of the 92-day window");
    if (!only) saveScannedIdentities(list, scan);
    return listTargets(scan.items, new Set(names), scan.ambiguous).filter((t) => t.avatarSrc);
  } catch (error) {
    log(`rescan failed: ${error.message}`);
    return [];
  }
}

function savedPickerModel(preferences) {
  return {
    rows: [...preferences.names].map((name) => ({ name, flame: "已保存", checked: true })),
    preserved: [],
    scheduled: preferences.scheduled,
    cached: true,
  };
}

function pickerSelection(payload, { rows, preserved }) {
  if (!Array.isArray(payload?.names) || typeof payload.scheduled !== "boolean") return null;
  const allowed = new Set(rows.filter(({ disabled }) => !disabled).map(({ name }) => name));
  for (const name of preserved) allowed.add(name);
  if (payload.names.some((name) => typeof name !== "string" || !allowed.has(name))) return null;
  return new Set([...payload.names, ...preserved]);
}

function pickerScanError(error, stage) {
  const details = `${error.message}
${error.stderr || ""}`;
  if (error.code === "BUSY") return "另一个续火花任务正在运行，请稍后重试。";
  if (/-1743|not authorized to send Apple events/i.test(details)) return "macOS 未授权抖音续火花控制 Chrome。";
  if (/Executing JavaScript through AppleScript is turned off/i.test(details)) return "Chrome 未开启 Apple 事件中的 JavaScript。";
  if (/page has no focus/i.test(details)) return "Chrome 窗口没有焦点，请让它保持在前台并重试。";
  if (/conversation list scan timed out/i.test(details)) return "扫描会话超时，请重开选人页面重试。";
  if (stage === "chrome") return "无法打开 Chrome，请确认已安装并能启动 Chrome。";
  if (stage === "messages") return "抖音私信列表未加载，请确认已登录且私信列表有会话。";
  return "无法读取私信会话列表，请重开选人页面重试。";
}

async function pickUi(fromApp = false) {
  const { createServer } = require("node:http");
  const { randomBytes } = require("node:crypto");
  const token = randomBytes(32).toString("hex");
  const nonce = randomBytes(18).toString("base64");
  const page = fs
    .readFileSync(path.join(__dirname, "pick.html"), "utf8")
    .replaceAll("__PICKER_TOKEN__", token)
    .replaceAll("__PICKER_NONCE__", nonce);
  const idleMs = 15 * 60 * 1000;
  const maxBodyBytes = 1024 * 1024;
  const sockets = new Set();
  let idle;
  let port;
  let url;
  let selection;
  let scanning = false;
  let stage = "chrome";
  let committed = false;

  const server = createServer((req, res) => {
    function reply(status, body, html = false) {
      if (res.destroyed) return;
      res.writeHead(status, {
        "Content-Type": html ? "text/html; charset=utf-8" : "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        Connection: "close",
      });
      res.end(html ? body : JSON.stringify(body));
    }

    async function handle() {
      const pageRequest = req.method === "GET" && req.url === "/";
      const refreshRequest = req.method === "GET" && req.url === "/scan?refresh=1";
      const scanRequest = refreshRequest || (req.method === "GET" && req.url === "/scan");
      const progressRequest = req.method === "GET" && req.url === "/scan-status";
      const saveRequest = req.method === "POST" && req.url === "/save";
      const request = {
        address: req.socket.remoteAddress,
        host: req.headers.host,
        origin: req.headers.origin,
        token: req.headers["x-picker-token"],
      };
      const hosts = req.rawHeaders.filter((header, i) => i % 2 === 0 && header.toLowerCase() === "host");
      if (hosts.length !== 1 || !pickerRequestAllowed(request, port, scanRequest || progressRequest || saveRequest ? token : undefined)) {
        return reply(403, { error: "Forbidden" });
      }
      if (!pageRequest && !scanRequest && !progressRequest && !saveRequest) return reply(404, { error: "Not found" });
      resetIdle();
      if (pageRequest) return reply(200, page, true);
      if (progressRequest) return reply(200, { stage });
      if (scanRequest) {
        const saved = loadList();
        if (!refreshRequest && selection) return reply(200, selection.model);
        if (!refreshRequest && saved) {
          selection = { model: savedPickerModel(saved), identities: saved.identities };
          return reply(200, selection.model);
        }
        if (scanning || committed) return reply(409, { error: "扫描或保存正在进行。" });
        scanning = true;
        stage = "chrome";
        try {
          const result = await withRunLock(() => ensureReady(true, (current) => { stage = current; }));
          const preferences = loadList();
          const model = pickerModel(result, preferences);
          const duplicates = ambiguousNames(result.items, result.ambiguous);
          const represented = new Set(model.rows.map(({ name }) => name));
          for (const name of preferences?.names ?? []) {
            if (!represented.has(name)) {
              model.rows.push(
                duplicates.has(name)
                  ? { name, flame: "本次未扫到", disabled: true, checked: false }
                  : { name, flame: "本次未扫到", checked: true }
              );
            }
          }
          model.preserved = [];
          selection = { model, result, identities: preferences?.identities };
          if (server.listening) {
            try {
              focusTabByUrl(url);
            } catch (_) {}
          }
          return reply(200, model);
        } catch (error) {
          console.error(`Picker: ${error.message}`);
          return reply(500, { error: pickerScanError(error, stage) });
        } finally {
          scanning = false;
        }
      }

      if (req.headers["content-type"] !== "application/json") return reply(415, { error: "Expected application/json" });
      if (!selection || scanning || committed) return reply(409, { error: "Picker unavailable" });
      const currentSelection = selection;
      if (Number(req.headers["content-length"]) > maxBodyBytes) return reply(413, { error: "Request too large" });
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > maxBodyBytes) return reply(413, { error: "Request too large" });
        chunks.push(chunk);
      }
      let payload;
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch (_) {
        return reply(400, { error: "Invalid JSON" });
      }
      const names = pickerSelection(payload, currentSelection.model);
      if (committed || scanning || selection !== currentSelection) return reply(409, { error: "Picker unavailable" });
      if (!names) return reply(400, { error: "Invalid selection" });
      const { result, identities } = currentSelection;
      const verified = result
        ? identitiesForSelection(names, result, identities)
        : identities && new Map([...names].map((name) => [name, identities.get(name) ?? null]));
      await withRunLock(() => {
        if (committed) throw new Error("Picker unavailable");
        saveList(names, payload.scheduled, verified);
        committed = true;
      });
      res.once("finish", () => {
        server.close();
        for (const socket of sockets) if (socket !== req.socket) socket.destroy();
      });
      reply(200, { count: names.size, fromApp });
    }

    handle().catch((error) => {
      console.error(`Picker: ${error.message}`);
      reply(500, { error: "Picker could not complete the request" });
    });
  });

  function resetIdle() {
    clearTimeout(idle);
    idle = setTimeout(() => {
      server.close();
      for (const socket of sockets) socket.destroy();
    }, idleMs);
  }

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.on("close", () => clearTimeout(idle));
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  port = server.address().port;
  url = `http://127.0.0.1:${port}`;
  resetIdle();
  try {
    openUrlInChrome(url);
  } catch (error) {
    server.close();
    throw error;
  }
}

// Saved chats outside the scanned window are still walked to in the conversation list.
function listTargets(items, list, ambiguous = []) {
  if (!list) return [];
  const duplicates = ambiguousNames(items, ambiguous);
  const targets = items
    .filter(({ name }) => list.has(name) && !duplicates.has(name))
    .map((item) => ({ ...item, ...classify(item) }));
  const seen = new Set(items.map(({ name }) => name));
  for (const name of list) {
    if (!seen.has(name) && !duplicates.has(name)) targets.push({ name, avatarSrc: "" });
  }
  return targets;
}

function legacySchedule(scheduled, list) {
  return scheduled && list === undefined;
}

function legacyScheduleTargets(items, ambiguous) {
  const duplicates = ambiguousNames(items, ambiguous);
  return items.map((item) => ({ ...item, ...classify(item) })).filter(({ name, need }) => need && !duplicates.has(name));
}

function selfTest() {
  const validCopy = JSON.parse(JSON.stringify(CFG));
  assert.equal(validateConfig(validCopy), validCopy);
  assert.throws(() => validateConfig({ ...validCopy, url: "" }), /missing or empty "url"/);
  assert.throws(
    () => validateConfig({ ...validCopy, selectors: { ...validCopy.selectors, emojiItemImage: "  " } }),
    /missing or empty "selectors\.emojiItemImage"/
  );

  const av = (host, key, q = "?biz_tag=aweme_im&from=3782654143&s=im_1&sc=avatar") =>
    `https://${host}.douyinpic.com/img/aweme-avatar/${key}~c5_168x168.webp${q}`;
  const k1 = "tos-cn-avt-0015_957323d478bb5d78a9a64e042b4946ab";
  assert.equal(avatarId(av("p11", k1)), k1);
  assert.equal(avatarId(av("p3", k1, "")), avatarId(av("p26", k1)), "same avatar on another CDN host");
  assert.notEqual(avatarId(av("p11", k1)), avatarId(av("p11", "tos-cn-avt-0015_66dc168d96e3e6a4b81c45fa7e018349")));
  assert.notEqual(avatarId("https://a.invalid/"), avatarId("https://b.invalid/"), "empty key falls back to the full URL");
  assert.equal(avatarId(""), "");
  const sharedScan = { partial: false, ambiguous: [], items: [
    { name: "A", avatarSrc: av("p3", "default_key") },
    { name: "B", avatarSrc: av("p11", "default_key") },
    { name: "C", avatarSrc: av("p26", k1) },
  ] };
  assert.deepEqual([...identitiesForSelection(["A", "C"], sharedScan, null)], [["A", null], ["C", av("p26", k1)]],
    "an avatar shared by several chats is not an identity");

  const cases = [
    [{ iconSrc: "x/gray_normal.png", text: "A\n[续火花]" }, { need: true, gray: true }],
    [{ iconSrc: "x/normal_normal.png", text: "A" }, { need: false, gray: false }],
    [{ iconSrc: "x/normal_normal.png", text: "A\n重燃中 1/3" }, { need: true, reignite: true }],
    [{ iconSrc: "", text: "A\nhello" }, { need: false }],
    [{ iconSrc: "x/gray_normal.png", text: "A\n重燃中 2/3" }, { need: true, gray: true, reignite: true }],
  ];
  for (const [item, want] of cases) {
    const got = classify(item);
    for (const [k, v] of Object.entries(want)) {
      if (got[k] !== v) throw new Error(`self-test failed: ${JSON.stringify(item)} expected ${k}=${v}, got ${got[k]}`);
    }
  }
  const st = { sent: { "catbb|u": 1, "Alex Bob|u": 2, "A|B|https://x/a.png": 3, "marked|": 4 } };
  const sent = sentNames(st);
  if (!sent.has("catbb")) throw new Error("self-test failed: exact name not matched");
  if (sent.has("Alex")) throw new Error("self-test failed: prefix of another sent name matched");
  if (!sent.has("A|B") || sent.has("A")) throw new Error("self-test failed: name containing |");
  if (!sent.has("marked")) throw new Error("self-test failed: --mark-sent key not matched");
  if (dayKey(new Date("2026-10-17T15:59:00Z")) !== "2026-10-17") throw new Error("self-test failed: Beijing day boundary (before midnight)");
  if (dayKey(new Date("2026-10-17T16:00:00Z")) !== "2026-10-18") throw new Error("self-test failed: Beijing day boundary (midnight)");
  const now = new Date(2026, 9, 19, 12, 0); // Monday
  const ages = [
    ["刚刚", 0],
    ["28分钟前", 0],
    ["14:19", 0],
    ["昨天 10:22", 1],
    ["前天", 2],
    ["周日", 1],
    ["周五", 3],
    ["周二", 6],
    ["周一", 7],
    ["10/02", 17],
    ["07/17", 94],
    ["2025/10/26", 358],
    ["12/31", 292],
    ["", null],
    ["???", null],
  ];
  for (const [label, want] of ages) {
    const got = ageDays(label, now);
    if (got !== want) throw new Error(`self-test failed: ageDays(${JSON.stringify(label)}) expected ${want}, got ${got}`);
  }
  const titles = [
    ["mY🌧", "mY🌧", true],
    ["YyYᰔᩚ", "YyYᰔᩚ", true],
    ["是啊R^ose", "是啊R^ose ", true],
    ["YaOoO_h", "YaOoO.h", false],
    ["", "catbb", false],
    ["Lindy", "catbb", false],
    ["🌧", "🌧", true],
    ["☁", "🌧", false],
    ["Yukiey 🐾孙妤琦", "Yukiey\u00a0🐾孙妤琦", true],
    ["Yukiey🐾孙妤琦", "Yukiey\u00a0🐾孙妤琦", false],
    ["a  b", "a b", true],
  ];
  for (const [title, name, want] of titles) {
    if (titleMatches(title, name) !== want) throw new Error(`self-test failed: titleMatches(${JSON.stringify(title)}, ${JSON.stringify(name)}) expected ${want}`);
  }
  const slot = {};
  if (!takeScheduledSlot(slot) || slot.done !== true) throw new Error("self-test failed: scheduled slot not claimed");
  if (takeScheduledSlot(slot)) throw new Error("self-test failed: claimed scheduled slot allowed");
  releaseScheduledSlot(slot);
  if (slot.done !== undefined || !takeScheduledSlot(slot)) throw new Error("self-test failed: released scheduled slot did not allow retry");

  const rows = [
    { name: "lit", iconSrc: "x/normal_normal.png", text: "lit" },
    { name: "gray", iconSrc: "x/gray_normal.png", text: "gray" },
    { name: "re", iconSrc: "", text: "re\n重燃中 1/3" },
    { name: "none", iconSrc: "", text: "none" },
  ];
  const eq = (a, b, what) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`self-test failed: ${what}: got ${JSON.stringify(a)}`);
  };
  eq(rows.map((r) => defaultPicked(r, null)), [true, true, true, false], "first-time default picks");
  eq(rows.map((r) => defaultPicked(r, new Set(["none"]))), [false, false, false, true], "saved list restores picks");
  eq(listTargets(rows, null).map((t) => t.name), [], "no list sends nothing");
  eq(listTargets(rows, new Set()).map((t) => t.name), [], "empty list sends nothing");
  eq(listTargets(rows, new Set(["lit", "gray", "none", "gone"])).map((t) => t.name), ["lit", "gray", "none", "gone"], "list targets");
  eq([withinPickWindow(92, PICK_DAYS), withinPickWindow(93, PICK_DAYS), withinPickWindow(null, PICK_DAYS)], [true, false, true], "92-day inclusive boundary");
  assert.throws(() => withinPickWindow(5), TypeError);
  eq([parseList({ names: ["gray"] }).scheduled, parseList({ names: ["gray"], scheduled: true }).scheduled, parseList({ names: [12] })], [false, true, null], "saved send mode");
  eq(listTargets([...rows, { ...rows[1], avatarSrc: "other" }], new Set(["gray", "lit", "none"])).map((t) => t.name), ["lit", "none"], "skip duplicate names and honor checked chats");
  eq([...ambiguousNames([{ name: "a b" }, { name: "a\u00a0b" }])].sort(), ["a b", "a\u00a0b"], "whitespace-variant names are both ambiguous");
  eq([...ambiguousNames([{ name: "x" }])], [], "lone name is not ambiguous");
  eq([titleMatches("a-b", "ab"), titleMatches("same", "same")], [false, true], "exact title verification");
  const pickerRequest = { address: "127.0.0.1", host: "127.0.0.1:49152", origin: "http://127.0.0.1:49152", token: "correct" };
  eq(pickerRequestAllowed(pickerRequest, 49152, "correct"), true, "valid loopback picker request");
  eq(pickerRequestAllowed({ ...pickerRequest, host: "other.test:49152" }, 49152, "correct"), false, "reject wrong Host");
  eq(pickerRequestAllowed({ ...pickerRequest, address: "192.0.2.1" }, 49152, "correct"), false, "reject non-loopback");
  eq(pickerRequestAllowed({ ...pickerRequest, origin: "https://other.test" }, 49152, "correct"), false, "reject cross-origin");
  eq([pickerRequestAllowed({ ...pickerRequest, token: "" }, 49152, "correct"), pickerRequestAllowed({ ...pickerRequest, token: "forged!" }, 49152, "correct")], [false, false], "reject missing and incorrect tokens");
  const model = pickerModel({ items: [...rows, { ...rows[1] }], partial: true }, { names: new Set(["gray", "none", "unseen"]), scheduled: true });
  eq([model.rows[1].disabled, model.rows[1].checked, model.rows[3].checked, model.scheduled], [true, false, true, true], "picker defaults and duplicate protection");
  eq([...pickerSelection({ names: ["none", "none"], scheduled: false }, model)], ["none", "unseen"], "deduplicate and retain old unseen names after a partial scan");
  eq([pickerSelection({ names: ["other"], scheduled: true }, model), pickerSelection({ names: ["gray"], scheduled: true }, model), pickerSelection({ names: [], scheduled: "true" }, model)], [null, null, null], "reject injected names, duplicates and invalid mode");
  eq([...pickerSelection({ names: [], scheduled: false }, pickerModel({ items: rows, partial: false }, { names: new Set(["unseen"]) }))], [], "complete scan drops stale names");
  eq([legacySchedule(true, undefined), legacySchedule(true, null), legacySchedule(true, parseList({ names: [] })), legacySchedule(false, undefined)], [true, false, false, false], "legacy fallback only for scheduled runs with missing file");
  eq(legacyScheduleTargets([...rows, { ...rows[1] }], []).map((t) => t.name), ["re"], "legacy fallback only sends gray or reigniting and skips duplicates");
  const p = [false, false, false, false];
  eq([applyPickInput(p, "1 3-4"), p], [true, [true, false, true, true]], "toggle range");
  eq([applyPickInput(p, "1"), p], [true, [false, false, true, true]], "toggle off");
  eq([applyPickInput(p, "a"), p], [true, [true, true, true, true]], "all");
  eq([applyPickInput(p, "n"), p], [true, [false, false, false, false]], "none");
  eq([applyPickInput(p, "5"), applyPickInput(p, "0"), applyPickInput(p, "x"), p], [false, false, false, [false, false, false, false]], "bad input ignored");
  const prevIdentities = new Map([
    ["seen", "https://img/old-seen.png"],
    ["unseen", "https://img/old-unseen.png"],
    ["dup", "https://img/old-dup.png"],
  ]);
  eq(
    Object.fromEntries(identitiesForSelection(
      new Set(["seen", "unseen", "dup", "fresh"]),
      {
        items: [
          { name: "seen", avatarSrc: "https://img/new-seen.png" },
          { name: "dup", avatarSrc: "https://img/dup.png" },
          { name: "fresh", avatarSrc: "https://img/fresh.png" },
        ],
        partial: false,
        ambiguous: ["dup"],
      },
      prevIdentities
    )),
    {
      seen: "https://img/new-seen.png",
      unseen: "https://img/old-unseen.png",
      dup: null,
      fresh: "https://img/fresh.png",
    },
    "complete scan updates seen, preserves unseen, and clears ambiguous identities"
  );
  eq(
    Object.fromEntries(identitiesForSelection(
      new Set(["seen", "unseen", "dup", "fresh"]),
      {
        items: [
          { name: "seen", avatarSrc: "https://img/new-seen.png" },
          { name: "fresh", avatarSrc: "https://img/fresh.png" },
        ],
        partial: true,
        ambiguous: ["dup"],
      },
      prevIdentities
    )),
    {
      seen: "https://img/old-seen.png",
      unseen: "https://img/old-unseen.png",
      dup: null,
      fresh: null,
    },
    "partial scan preserves previous identities and ignores newly seen names"
  );
  console.log(`self-test passed (${cases.length} classification + 4 state + 2 day-key + ${ages.length} age + ${titles.length} title + 3 scheduled-slot + 14 list, mode and cutoff + 11 picker and legacy schedule cases + 2 identity-cache cases)`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--version")) {
    console.log(JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version);
    return;
  }
  if (args.includes("--self-test")) {
    selfTest();
    return;
  }
  if (args.includes("--pick-ui")) {
    await pickUi(args.includes("--from-app"));
    return;
  }
  if (args.includes("--pick")) {
    await pick();
    return;
  }
  const marking = args.includes("--mark-failed") || args.includes("--mark-sent");
  if (marking && args.includes("--dry-run")) throw new Error("--dry-run cannot mark chats as sent");
  if (marking || args.includes("--run") || args.includes("--dry-run")) {
    return withRunLock(() => run(args));
  }
  console.error("usage: huohua.js --pick-ui | --pick | --dry-run | --run | --self-test | --version | --mark-sent NAME... | --mark-failed [--only NAME]");
  process.exitCode = 64;
}

let quietFailure = false;

async function run(args) {
  if (!args.includes("--dry-run")) migrateLegacyState();

  if (args.includes("--mark-failed")) {
    const state = loadState();
    let lines = [];
    try {
      lines = fs.readFileSync(LOG_FILE, "utf8").split("\n");
    } catch (_) {
      console.log("no log file");
      return;
    }
    const start = lines.map((l) => l.includes("run start")).lastIndexOf(true);
    const names = new Set();
    for (const line of lines.slice(start >= 0 ? start : 0)) {
      const m = line.match(/\] fail (.*): /);
      if (m) names.add(m[1]);
    }
    for (const name of names) {
      state.sent[`${name}|`] = new Date().toISOString();
      clearPending(state, name);
    }
    saveState(state);
    console.log(`marked ${names.size} failed-verification chats as sent today`);
    return;
  }

  if (args.includes("--mark-sent")) {
    const names = args
      .slice(args.indexOf("--mark-sent") + 1)
      .filter((a) => !a.startsWith("--"));
    const state = loadState();
    for (const name of names) {
      state.sent[`${name}|`] = new Date().toISOString();
      clearPending(state, name);
    }
    saveState(state);
    console.log(`marked ${names.length} as sent today`);
    return;
  }

  const dryRun = args.includes("--dry-run");
  const onlyIdx = args.indexOf("--only");
  const onlyArg = args.find((a) => a.startsWith("--only="));
  const only = onlyIdx >= 0 ? args[onlyIdx + 1] : onlyArg?.slice("--only=".length);
  if ((onlyIdx >= 0 || onlyArg) && (!only || only.startsWith("--"))) throw new Error("--only requires an exact conversation name");
  const scheduled = args.includes("--scheduled");
  const list = loadList();
  if (list === null) throw new Error(`send list ${LIST_FILE} is unreadable; fix or re-save it with --pick-ui`);
  const requiresList = args.includes("--require-list");
  const legacy = !requiresList && legacySchedule(scheduled, list);
  if (!legacy && (!list?.names.size || (scheduled && !list.scheduled))) {
    if (!scheduled || dryRun) console.log("没有启用的发送名单。用 --pick 勾选会话并设置发送模式。");
    else if (requiresList) console.log("定时发送已暂停：请保存非空名单并设置为定时模式。");
    return;
  }

  if (scheduled && requiresList && !dryRun && !isScheduledTimeDue()) return;

  const state = loadState();
  if (scheduled && !dryRun && state.done) return;
  // Scheduled retries run every 10 minutes; only the first failure of the day notifies.
  quietFailure = scheduled && !dryRun && Boolean(state.failedAt);
  try {
    await processTargets({ state, scheduled, list, legacy, only, dryRun });
  } catch (error) {
    if (!dryRun) {
      state.failedAt = new Date().toISOString();
      saveState(state);
    }
    throw error;
  }
}

function buildSkippedDetails(groups) {
  const seen = new Set();
  const skipped = [];
  for (const [names, reason] of groups) {
    for (const name of names) {
      if (seen.has(name)) continue;
      seen.add(name);
      skipped.push({ name, reason });
    }
  }
  return skipped;
}

function printRunDetails({ failed = [], skipped = [], untried = [] }) {
  console.log(`续火花详情: ${JSON.stringify({ failed, skipped, untried })}`);
}

async function processTargets({ state, scheduled, list, legacy, only, dryRun }) {
  const alreadySent = sentNames(state);
  const requested = list && [...list.names].filter((name) => !only || name === only);
  const pending = (state.pending || []).filter((name) => (!only || name === only) && (legacy || list.names.has(name)));
  if (pending.length) {
    console.log(`上次发送结果待核实，今天跳过：${pending.join("、")}`);
    if (!dryRun) process.exitCode = 1;
  }
  if (requested && requested.every((name) => alreadySent.has(name) || pending.includes(name))) {
    if (!requested.length) console.log("没有待发送会话。");
    else if (dryRun) console.log("演练结束，未发送贴纸。");
    else if (!pending.length || scheduled) {
      // A pending name left by a killed manual run must still end today's
      // scheduled checks, or they would rerun every 10 minutes.
      if (!pending.length) console.log(`今天已发过，跳过 ${requested.length} 个会话。`);
      // --only covers one name, so it must not end the day for the rest of the list.
      if (!only) {
        state.done = true;
        delete state.failedAt;
        saveState(state);
      }
    }
    if (!dryRun) {
      const skipped = requested.map((name) => ({
        name,
        reason: pending.includes(name) ? "pending" : "sent_today",
      }));
      console.log(`续火花: sent 0, skipped ${skipped.length}, failed 0`);
      printRunDetails({ skipped });
    }
    return;
  }

  const needSend = requested ? requested.filter((name) => !alreadySent.has(name) && !pending.includes(name)) : [];
  const canReuse = !legacy && Boolean(list.identities) && needSend.every((name) => list.identities.get(name));
  let selected;
  let skippedNames = [];
  let partialScan = false;
  if (canReuse) {
    selected = requested.map((name) => ({ name, avatarSrc: list.identities.get(name) || "" }));
    if (!dryRun && needSend.length) {
      await ensureMessagesReady();
      await returnToList();
    }
  } else {
    const scan = await ensureReady(!legacy);
    if (!legacy && scan.partial) throw new Error("duplicate-name check did not reach the end of the 92-day window");
    partialScan = Boolean(scan.partial);
    const { items, ambiguous } = scan;
    const duplicates = ambiguousNames(items, ambiguous);
    selected = legacy ? legacyScheduleTargets(items, ambiguous) : listTargets(items, list.names, ambiguous);
    skippedNames = [...duplicates].filter((name) => (legacy || list.names.has(name)) && (!only || name === only));
    if (!legacy && !dryRun && !only) saveScannedIdentities(list, scan);
  }
  const targets = selected.filter((t) => (!only || t.name === only) && !pending.includes(t.name));
  if (skippedNames.length) console.log(`同名已跳过：${skippedNames.join("、")}`);

  if (dryRun) {
    for (const t of targets) {
      if (!alreadySent.has(t.name)) console.log(`[待发送] ${t.name}`);
    }
    console.log("演练结束，未发送贴纸。");
    return;
  }
  if (!targets.length) {
    const skipped = buildSkippedDetails([
      [pending, "pending"],
      [skippedNames, "duplicate"],
    ]);
    // A partial legacy scan may have missed gray chats further down, so it does not end the day.
    if ((!pending.length || scheduled) && !only && !partialScan) {
      state.done = true;
      delete state.failedAt;
      saveState(state);
    }
    console.log("没有待发送会话。");
    console.log(`续火花: sent 0, skipped ${skipped.length}, failed 0`);
    printRunDetails({ skipped });
    return;
  }

  const results = [];
  log("run start");
  let noFocusStreak = 0;
  let untried = [];
  const queueOf = (list) => {
    let i = 0;
    return { next: async () => list[i++] ?? null, rest: () => list.slice(i) };
  };
  // Returns false when the run must stop (schedule turned off or no page focus).
  const sendBatch = async (queue) => {
    for (let target; (target = await queue.next()) !== null;) {
      const currentList = loadList();
      if (!legacy && !currentList) throw new Error("send list disappeared or became unreadable mid-run");
      if (!(legacy && legacySchedule(scheduled, currentList))) {
        if (scheduled && !currentList?.scheduled) {
          console.log("定时已关闭，停止发送。");
          return false;
        }
        if (!currentList?.names.has(target.name)) continue;
      }
      const key = keyOf(target);
      if (alreadySent.has(target.name)) {
        log(`skip ${target.name}: already sent today`);
        results.push({ name: target.name, ok: true, skipped: true });
        continue;
      }
      let result;
      try {
        result = await sendTo(target, state, { scheduled });
      } catch (error) {
        // Once a click is reserved or state write fails, abort rather than continuing.
        if (error.code === "DAY_CHANGED" || error.abortRun || state.pending?.includes(target.name)) throw error;
        result = { ok: false, reason: error.message, stale: error.code === "IDENTITY_STALE" };
      }
      if (result.ok) {
        clearPending(state, target.name);
        alreadySent.add(target.name);
        state.sent[key] = new Date().toISOString();
        saveState(state);
        log(`ok ${target.name}`);
        results.push({ name: target.name, ok: true });
      } else {
        log(`fail ${target.name}: ${result.reason}`);
        results.push({ name: target.name, ok: false, reason: result.reason, stale: result.stale });
      }
      noFocusStreak = !result.ok && result.noFocus ? noFocusStreak + 1 : 0;
      if (noFocusStreak >= NO_FOCUS_LIMIT) {
        untried = queue.rest().filter((t) => !alreadySent.has(t.name));
        log(`abort: ${NO_FOCUS_LIMIT} targets in a row failed with no page focus; ${untried.length} not tried`);
        return false;
      }
    }
    return true;
  };
  let finished;
  if (canReuse) {
    // Chats go in today's screen order: walk down from the top and send to each saved friend
    // the walk reaches. The saved list's own order does not matter.
    for (const t of targets.filter((t) => alreadySent.has(t.name))) {
      log(`skip ${t.name}: already sent today`);
      results.push({ name: t.name, ok: true, skipped: true });
    }
    const walk = walkDue(targets.filter((t) => !alreadySent.has(t.name)));
    finished = await sendBatch(walk);
    if (finished && walk.rest().length && walk.focusLost()) {
      // A background tab stops rendering rows, so the walk ended blind: not tried, not failed.
      untried = walk.rest();
      log(`abort: page lost focus during the walk; ${untried.length} not tried`);
      finished = false;
    } else if (finished) {
      for (const t of walk.rest()) {
        log(`fail ${t.name}: not found in the chat list`);
        results.push({ name: t.name, ok: false, reason: "not found in the chat list" });
      }
    }
  } else {
    finished = await sendBatch(queueOf(targets));
  }
  const stale = results.filter((r) => r.stale);
  if (finished && canReuse && stale.length) {
    // A changed avatar must not cost the friend today's streak: rescan once, refresh the saved
    // identities and retry with the avatars seen now.
    const retry = await rescanTargets(stale.map((r) => r.name), list, only);
    if (retry.length) {
      const retried = new Set(retry.map((t) => t.name));
      const replaced = results.filter((r) => r.stale && retried.has(r.name));
      results.splice(0, results.length, ...results.filter((r) => !replaced.includes(r)));
      await sendBatch(queueOf(retry));
      // A retry cut short (schedule turned off, name removed) must not erase the recorded failure.
      const accounted = new Set([...results, ...untried].map((r) => r.name));
      results.push(...replaced.filter((r) => !accounted.has(r.name)));
    }
  }

  if (!canReuse) runJs(jsSetSearch(""));

  const sentList = results.filter((r) => r.ok && !r.skipped);
  const skippedList = results.filter((r) => r.skipped);
  const sent = sentList.length;
  const skippedDetails = buildSkippedDetails([
    [skippedList.map((r) => r.name), "sent_today"],
    [pending, "pending"],
    [skippedNames, "duplicate"],
  ]);
  const skipped = skippedDetails.length;
  const failed = results.filter((r) => !r.ok);

  const aborted = untried.length > 0 || noFocusStreak >= NO_FOCUS_LIMIT;
  if (failed.length === 0 && !aborted && !pending.length) {
    if (!only) state.done = true;
    delete state.failedAt;
  } else {
    state.failedAt = new Date().toISOString();
  }
  saveState(state);
  const summary = `续火花: sent ${sent}, skipped ${skipped}, failed ${failed.length}${aborted ? `, not tried ${untried.length} (aborted: no page focus)` : ""}`;
  console.log(summary);
  printRunDetails({
    failed: failed.map((r) => ({ name: r.name, reason: String(r.reason ?? "") })),
    skipped: skippedDetails,
    untried: untried.map((t) => t.name),
  });
  const names = (list) => (list.length ? list.map((r) => r.name).join("、") : "无");
  console.log(`已发送 (${sent}): ${names(sentList)}`);
  console.log(`未续火-今天已发过 (${skippedList.length}): ${names(skippedList)}`);
  console.log(`失败 (${failed.length}): ${failed.length ? "" : "无"}`);
  for (const f of failed) console.log(`  FAIL ${f.name}: ${f.reason}`);
  if (aborted) {
    console.log(`中止: 页面没有焦点（Chrome 在后台、标签被切走或锁屏）。未处理 (${untried.length}): ${names(untried)}`);
  }
  if (!(quietFailure && (failed.length || aborted))) notify(summary);
  if (aborted) process.exitCode = 2;
  else if (failed.length > 0) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((err) => {
    if (err.code === "BUSY") {
      if (!process.argv.includes("--scheduled")) {
        console.error(err.message);
        process.exitCode = 75;
      }
      return;
    }
    log(`fatal: ${err.message}`);
    if (!quietFailure) notify(`续火花失败: ${err.message}`);
    console.error(`fatal: ${err.message}`);
    process.exitCode = 2;
  });
} else {
  module.exports = {
    classify,
    ambiguousNames,
    defaultPicked,
    applyPickInput,
    flameLabel,
    pickerRequestAllowed,
    pickerModel,
    pickerSelection,
    listTargets,
    legacySchedule,
    legacyScheduleTargets,
    selfTest,
  };
}

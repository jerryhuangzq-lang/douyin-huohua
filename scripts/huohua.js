#!/usr/bin/env node
"use strict";

const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, "config.json"), "utf8"));
const S = CFG.selectors;
// State lives outside the package so it survives npm/brew upgrades and read-only installs.
const STATE_DIR = path.resolve(process.env.HUOHUA_HOME || path.join(require("os").homedir(), ".douyin-huohua"));
const LEGACY_STATE_DIR = path.join(ROOT, "state");
const STATE_FILE = path.join(STATE_DIR, "last-run.json");
const LOG_FILE = path.join(STATE_DIR, "huohua.log");
const AS_SCRIPT = path.join(__dirname, "chrome-js.applescript");

// Migrate the send ledger before allowing a new run to claim any chats.
function migrateLegacyState() {
  const legacy = path.join(LEGACY_STATE_DIR, "last-run.json");
  if (legacy === STATE_FILE || fs.existsSync(STATE_FILE)) return;
  let state;
  try {
    state = readState(legacy);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  saveState(state);
  try {
    fs.copyFileSync(path.join(LEGACY_STATE_DIR, "huohua.log"), LOG_FILE, fs.constants.COPYFILE_EXCL);
  } catch (error) {
    if (!["ENOENT", "EEXIST"].includes(error.code)) log(`legacy log migration: ${error.message}`);
  }
}

// macOS lockf locks the inherited descriptor. The kernel releases it even on SIGKILL.
async function withRunLock(work) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const fd = fs.openSync(path.join(STATE_DIR, "run.lock"), "a", 0o600);
  try {
    try {
      execFileSync("/usr/bin/lockf", ["-s", "-t", "0", "3"], { stdio: ["ignore", "ignore", "inherit", fd] });
    } catch (error) {
      if (error.status !== 75) throw error;
      throw Object.assign(new Error("Another streak operation is in progress"), { code: "BUSY" });
    }
    return await work();
  } finally {
    fs.closeSync(fd);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function log(line) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${line}\n`);
  } catch (_) {
    // Logging is best-effort; the sandboxed session cannot write here.
  }
}

function notify(message) {
  const safe = String(message).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  try {
    execFileSync("osascript", ["-e", `display notification "${safe}" with title "Douyin 续火花"`], {
      stdio: "ignore",
    });
  } catch (_) {
    // Notifications are best-effort.
  }
}

function runJs(js) {
  return execFileSync("osascript", [AS_SCRIPT, CFG.urlNeedle, js], { encoding: "utf8" }).trim();
}

const clickHelper =
  "const click=(el)=>{for(const ev of ['pointerdown','mousedown','pointerup','mouseup','click'])el.dispatchEvent(new MouseEvent(ev,{bubbles:true,cancelable:true,view:window}))};";

function classify(item) {
  const gray = String(item.iconSrc || "").includes(CFG.grayToken);
  const reignite = String(item.text || "").includes(CFG.reigniteToken);
  return { gray, reignite, need: gray || reignite };
}

function keyOf(item) {
  return `${item.name}|${item.avatarSrc}`;
}

function sentNames(state) {
  // Keys are "name|avatar"; names may contain "|" themselves, so split at the last one.
  return new Set(Object.keys(state.sent).map(k => k.slice(0, k.lastIndexOf("|")).trim()));
}

// Douyin streak days reset on Beijing time, not on the laptop's timezone.
function dayKey(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

function today() {
  return dayKey();
}

function readState(file) {
  const raw = fs.readFileSync(file, "utf8");
  let state;
  try {
    state = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid send history in ${file}: ${error.message}`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(state?.date) ||
      !state.sent || typeof state.sent !== "object" || Array.isArray(state.sent) ||
      (state.pending !== undefined && (!Array.isArray(state.pending) || state.pending.some(n => typeof n !== "string")))) {
    throw new Error(`Invalid send history in ${file}; restore it before retrying`);
  }
  return state;
}

function loadState() {
  const date = today();
  try {
    const state = readState(STATE_FILE);
    if (state.date === date) return state;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return { date, sent: {} };
}

function writeJson(file, data) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const pending = file + "." + process.pid;
  try {
    fs.writeFileSync(pending, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(pending, file);
  } finally {
    fs.rmSync(pending, { force: true });
  }
}

function saveState(state) {
  writeJson(STATE_FILE, state);
}

function clearPending(state, name) {
  if (!state.pending) return;
  state.pending = state.pending.filter(n => n !== name);
  if (!state.pending.length) delete state.pending;
}

// Strict once per Beijing day: the slot is claimed before the run starts, so a
// failed attempt does not earn a retry later that day.
function takeScheduledSlot(state) {
  if (state.done) return false;
  state.done = true;
  return true;
}

async function waitFor(js, ok, timeoutMs, intervalMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = runJs(js);
      if (ok(value)) return value;
    } catch (_) {
      // AppleScript can fail while Chrome or the page is still loading.
    }
    await sleep(intervalMs);
  }
  return null;
}

function jsSetSearch(text) {
  return `(function(){
    const inp=[...document.querySelectorAll('input')].find(i=>i.placeholder==='搜索');
    if(!inp)return 'NO_SEARCH';
    if(inp.value===${JSON.stringify(text)})return 'UNCHANGED';
    const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
    setter.call(inp,${JSON.stringify(text)});
    inp.dispatchEvent(new Event('input',{bubbles:true}));
    return 'OK';
  })()`;
}

// Stop scanning once a whole page of rows was last active more than this many days ago.
const OLD_DAYS = 10;
const PICK_DAYS = 92;
const PICK_SCAN_MS = 300000;

// Abort a run after this many targets in a row failed because the page had no focus.
const NO_FOCUS_LIMIT = 3;

// Days since the last message from a row's time label ("刚刚", "28分钟前", "14:19",
// "昨天 10:22", "周五", "07/17", "2025/10/26"); null when unrecognised.
// Serialised into the page, so it must not reference anything outside itself.
function ageDays(label, now = new Date()) {
  const s = String(label || "").trim();
  if (!s) return null;
  if (s === "刚刚" || /秒前|分钟前|小时前/.test(s) || /^\d{1,2}:\d{2}$/.test(s)) return 0;
  if (s.startsWith("昨天")) return 1;
  if (s.startsWith("前天")) return 2;
  const day = 86400000;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const week = s.match(/^(?:周|星期)([日一二三四五六])/);
  if (week) return (today.getDay() - "日一二三四五六".indexOf(week[1]) + 7) % 7 || 7;
  let m = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (m) return Math.round((today - new Date(+m[1], m[2] - 1, +m[3])) / day);
  m = s.match(/^(\d{1,2})[\/-](\d{1,2})/);
  if (m) {
    let d = new Date(today.getFullYear(), m[1] - 1, +m[2]);
    if (d > today) d = new Date(today.getFullYear() - 1, m[1] - 1, +m[2]);
    return Math.round((today - d) / day);
  }
  return null;
}

function withinPickWindow(age, cutoff = PICK_DAYS) {
  return age === null || age <= cutoff;
}

// The picker scans farther than a send run.
function jsStartScan(full = false) {
  return `(function(){
    const S=${JSON.stringify(S)};
    const first=document.querySelector(S.conversationItem);
    if(!first)return 'NO_ITEMS';
    let sc=first;
    while(sc&&sc!==document.body){
      if(sc.scrollHeight>sc.clientHeight+20)break;
      sc=sc.parentElement;
    }
    if(!sc)return 'NO_SCROLLER';
    window.__huohuaScan={items:Object.create(null),done:false,partial:false,ambiguous:Object.create(null),slots:Object.create(null)};
    const withinPickWindow=${withinPickWindow.toString()};
    const ageDays=${ageDays.toString()};
    const cutoff=${full ? PICK_DAYS : OLD_DAYS};
    const deadline=Date.now()+${full ? PICK_SCAN_MS : 140000};
    const collect=()=>{
      const scTop=sc.getBoundingClientRect().top;
      [...document.querySelectorAll(S.conversationItem)].forEach(it=>{
        const icon=it.querySelector(S.streakIcon);
        const av=it.querySelector('img:not(.commonStreakicon)');
        const nm=it.querySelector(S.nameText);
        const lines=(it.innerText||'').split('\\n').map(s=>s.trim()).filter(Boolean);
        // innerText's first line can collapse name+streak+time into one string
        // while the drawer is mid-animation; the title node is stable.
        const name=((nm?nm.textContent:lines[0])||'').trim();
        if(!name)return;
        // The list is virtualised, so one chat is seen on several pages. Its offset in the
        // whole list tells re-mounts apart from a second chat with the same name (and maybe
        // the same default avatar). A chat that moves mid-scan also looks doubled: skipping it is safe.
        // Rows are ~70px tall; 30px tolerance absorbs subpixel drift and icons settling.
        const y=it.getBoundingClientRect().top-scTop+sc.scrollTop;
        const ys=(window.__huohuaScan.slots[name]??=[]);
        if(!ys.some(v=>Math.abs(v-y)<=30))ys.push(y);
        if(ys.length>1)window.__huohuaScan.ambiguous[name]=true;
        const age=ageDays(it.querySelector(S.timeStr)?.textContent);
        if(${full}&&!withinPickWindow(age,cutoff))return;
        // Keyed by name alone: a late-loading avatar must not turn one chat into two items.
        // Real same-name chats are caught by the offset check above.
        const key=name;
        const prev=window.__huohuaScan.items[key];
        if(prev&&prev.iconSrc&&!icon)return;
        window.__huohuaScan.items[key]={name,text:it.innerText||'',preview:lines[lines.length-1]||'',iconSrc:icon?icon.src:'',avatarSrc:av?av.src:'',age};
      });
    };
    const sleep=ms=>new Promise(r=>setTimeout(r,ms));
    // Streak icons render asynchronously after a row mounts: do not scroll until
    // the mounted rows (names + icons) have been unchanged for two polls.
    const sig=()=>[...document.querySelectorAll(S.conversationItem)].map(it=>{
      const nm=it.querySelector(S.nameText);
      const ic=it.querySelector(S.streakIcon);
      return (nm?nm.textContent:'')+(ic?ic.src:'');
    }).join('|');
    const settle=async()=>{
      await sleep(700);
      let prev=sig(),same=0;
      for(let i=0;i<12&&same<2;i++){
        await sleep(350);
        collect();
        const cur=sig();
        if(cur===prev)same++;else{same=0;prev=cur;}
      }
    };
    const allOld=()=>{
      const its=[...document.querySelectorAll(S.conversationItem)];
      return its.length>0&&its.every(it=>{
        const t=it.querySelector(S.timeStr);
        const a=ageDays(t?t.textContent:'');
        return a!==null&&a>cutoff;
      });
    };
    (async()=>{
      sc.scrollTop=0;
      await settle();
      let top=0;
      while(Date.now()<deadline){
        if(allOld()){
          window.__huohuaScan.done=true;
          return;
        }
        // Step from where the list really is: scrollTop is clamped at the bottom, and a
        // running total would jump past rows that lazy-load there.
        top=sc.scrollTop+(sc.clientHeight||600);
        sc.scrollTop=top;
        await settle();
        if(sc.scrollTop+sc.clientHeight>=sc.scrollHeight-2){
          // The list lazy-loads older rows at the bottom; only finish once the height stops growing.
          const h=sc.scrollHeight;
          await sleep(1000);
          if(sc.scrollHeight===h){
            window.__huohuaScan.done=true;
            return;
          }
        }
      }
      window.__huohuaScan.partial=true;
      window.__huohuaScan.done=true;
    })();
    return 'STARTED';
  })()`;
}

async function scanAll(full = false) {
  await returnToList();
  const started = runJs(jsStartScan(full));
  if (started !== "STARTED") throw new Error(`Could not scan conversation list: ${started}`);
  const done = await waitFor(
    `(function(){return window.__huohuaScan&&window.__huohuaScan.done?'YES':'NO'})()`,
    (v) => v === "YES",
    full ? PICK_SCAN_MS + 10000 : 150000,
    500
  );
  if (!done) throw new Error("conversation list scan timed out");
  const raw = runJs(`(function(){const scan=window.__huohuaScan;return JSON.stringify({items:Object.values(scan.items),partial:scan.partial,ambiguous:Object.keys(scan.ambiguous)})})()`);
  const scan = JSON.parse(raw);
  runJs(SCROLL_LIST_TOP);
  return scan;
}

async function ensureReady(full = false) {
  let probe = "";
  try {
    probe = runJs("(function(){return location.href})()");
  } catch (_) {
    probe = "";
  }
  if (!probe || probe.includes("__NO_TAB__") || probe.includes("__NO_WINDOW__")) {
    execFileSync("open", ["-a", "Google Chrome", CFG.url]);
  }

  // The full-page chat (CFG.url) has no drawer to open: it is ready once its search box exists.
  const imEntry = `(function(){return [...document.querySelectorAll('input')].some(i=>i.placeholder==='搜索')?'YES':'NO'})()`;
  let entry = await waitFor(imEntry, (v) => v === "YES", 20000, 1000);
  if (!entry) {
    // A cold Chrome start or a discarded tab can take far longer than 20 s; one
    // reload wakes it instead of failing the whole day.
    try {
      runJs("(function(){location.reload();return 'OK'})()");
    } catch (_) {
      // No douyin tab (yet); the second wait below covers the cold-start path.
    }
    entry = await waitFor(imEntry, (v) => v === "YES", 60000, 1500);
  }
  if (!entry) throw new Error("douyin chat page not loaded or not logged in (no search box)");

  await ensureFocus();

  const ready = await waitFor(
    `(function(){return document.querySelectorAll(${JSON.stringify(S.conversationItem)}).length>0?'YES':'NO'})()`,
    (v) => v === "YES",
    30000,
    700
  );
  if (!ready) throw new Error("private message list is empty (not logged in or failed to load)");

  return scanAll(full);
}

// Missing or legacy preferences default to manual mode.
const LIST_FILE = path.join(STATE_DIR, "list.json");

function parseList(list) {
  if (!Array.isArray(list?.names) || list.names.some((name) => typeof name !== "string" || !name.trim())) return null;
  return { names: new Set(list.names), scheduled: list.scheduled === true };
}

function loadList() {
  try {
    return parseList(JSON.parse(fs.readFileSync(LIST_FILE, "utf8")));
  } catch (error) {
    return error.code === "ENOENT" ? undefined : null;
  }
}

function saveList(names, scheduled) {
  writeJson(LIST_FILE, { updated: new Date().toISOString(), names: [...names], scheduled });
}

function ambiguousNames(items, ambiguous = []) {
  const result = new Set(ambiguous);
  const seen = new Set();
  for (const { name } of items) {
    if (seen.has(name)) result.add(name);
    seen.add(name);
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
  const { rows, partial, preserved, scheduled: initialMode } = pickerModel(scan, loadList());
  if (partial) console.log("扫描达到 5 分钟上限。未扫到的选择会保留。");
  let scheduled = initialMode;
  const picked = rows.map(row => row.checked);
  const rl = require("readline").createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => new Promise((resolve) => {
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
  const names = new Set([...rows.filter((_, i) => picked[i]).map(row => row.name), ...preserved]);
  saveList(names, scheduled);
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

function pickerSelection(payload, { rows, preserved }) {
  if (!Array.isArray(payload?.names) || typeof payload.scheduled !== "boolean") return null;
  const allowed = new Set(rows.filter(({ disabled }) => !disabled).map(({ name }) => name));
  for (const name of preserved) allowed.add(name);
  if (payload.names.some((name) => typeof name !== "string" || !allowed.has(name))) return null;
  return new Set([...payload.names, ...preserved]);
}

async function pickUi() {
  const { createServer } = require("node:http");
  const { randomBytes } = require("node:crypto");
  const token = randomBytes(32).toString("hex");
  const nonce = randomBytes(18).toString("base64");
  const page = fs.readFileSync(path.join(__dirname, "pick.html"), "utf8")
    .replaceAll("__PICKER_TOKEN__", token).replaceAll("__PICKER_NONCE__", nonce);
  const idleMs = 15 * 60 * 1000;
  const maxBodyBytes = 1024 * 1024;
  const sockets = new Set();
  let idle;
  let port;
  let url;
  let scan;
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
      const scanRequest = req.method === "GET" && req.url === "/scan";
      const saveRequest = req.method === "POST" && req.url === "/save";
      const request = {
        address: req.socket.remoteAddress,
        host: req.headers.host,
        origin: req.headers.origin,
        token: req.headers["x-picker-token"],
      };
      const hosts = req.rawHeaders.filter((header, i) => i % 2 === 0 && header.toLowerCase() === "host");
      if (hosts.length !== 1 || !pickerRequestAllowed(request, port, scanRequest || saveRequest ? token : undefined)) {
        return reply(403, { error: "Forbidden" });
      }
      if (!pageRequest && !scanRequest && !saveRequest) return reply(404, { error: "Not found" });
      resetIdle();
      if (pageRequest) return reply(200, page, true);
      if (scanRequest) {
        scan ??= withRunLock(async () => {
          const result = await ensureReady(true);
          const model = pickerModel(result, loadList());
          if (server.listening) {
            try { execFileSync("osascript", ["-e", FRONT_TAB_AS, url]); } catch (_) {}
          }
          return model;
        }).catch((error) => {
          scan = undefined; // let a page reload retry instead of replaying the failure
          throw error;
        });
        return reply(200, await scan);
      }

      if (req.headers["content-type"] !== "application/json") return reply(415, { error: "Expected application/json" });
      if (!scan || committed) return reply(409, { error: "Picker unavailable" });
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
      const names = pickerSelection(payload, await scan);
      if (committed) return reply(409, { error: "Picker unavailable" });
      if (!names) return reply(400, { error: "Invalid selection" });
      saveList(names, payload.scheduled);
      committed = true;
      res.once("finish", () => {
        server.close();
        for (const socket of sockets) if (socket !== req.socket) socket.destroy();
      });
      reply(200, { count: names.size });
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
    execFileSync("/usr/bin/open", ["-a", "Google Chrome", url]);
  } catch (error) {
    server.close();
    throw error;
  }
}

function jsClickRow(target) {
  return `(function(){${clickHelper}
    const S=${JSON.stringify(S)};
    const NAME=${JSON.stringify(target.name)};
    // Same naming as the scan: the title node, else the first text line (rows without the title class).
    const nameOf=x=>{
      const nm=x.querySelector(S.nameText);
      const lines=(x.innerText||'').split('\\n').map(s=>s.trim()).filter(Boolean);
      return ((nm?nm.textContent:lines[0])||'').trim();
    };
    // Exact only: target names come from this same title node during the scan, and a loose
    // match could pick a look-alike contact ("YaOoO.h" for "YaOoO_h") that the title check cannot tell apart.
    const matches=[...document.querySelectorAll(S.conversationItem)].filter(x=>nameOf(x)===NAME);
    if(matches.length!==1)return matches.length?'AMBIGUOUS':'NOT_FOUND';
    const it=matches[0];
    it.scrollIntoView({block:'center'});
    click(it);
    return 'CLICKED';
  })()`;
}

const SCROLL_LIST_TOP =`(function(){const S=${JSON.stringify(S)};let a=document.querySelector(S.conversationItem);while(a&&a!==document.body){if(a.scrollHeight>a.clientHeight+20)break;a=a.parentElement}if(a)a.scrollTop=0;return 'OK'})()`;

// Scroll the conversation list one page down: MOVED, BOTTOM (could not move) or NO_SCROLLER.
const SCROLL_LIST_PAGE =`(function(){const S=${JSON.stringify(S)};let a=document.querySelector(S.conversationItem);while(a&&a!==document.body){if(a.scrollHeight>a.clientHeight+20)break;a=a.parentElement}if(!a||a===document.body)return 'NO_SCROLLER';const b=a.scrollTop;a.scrollTop=b+(a.clientHeight||600);return a.scrollTop>b+1?'MOVED':'BOTTOM'})()`;

// The full-page chat sets document.title to the open chat's name.
function titleMatches(title, name) {
  return Boolean(name) && String(title || "").trim() === String(name).trim();
}

const JS_TITLE_EDITOR = `(function(){return JSON.stringify([document.title,!!document.querySelector(${JSON.stringify(S.editor)})])})()`;

// Guards against sending to the previous chat when a click did not switch chats.
async function waitChatOpen(target) {
  let last = "";
  const ok = await waitFor(
    JS_TITLE_EDITOR,
    (v) => {
      const [title, hasEditor] = JSON.parse(v);
      last = title;
      return hasEditor && titleMatches(title, target.name);
    },
    5000,
    250
  );
  // The title can flip before the chat pane re-renders its editor.
  if (ok !== null) await sleep(300);
  return { ok: ok !== null, title: last };
}

// Rows are clicked in scan order (top to bottom), so the list is not reset between targets:
// the next target is on screen or further down. A sent chat jumps to the top and only shifts
// rows above the remaining targets. At the bottom, restart from the top once, then give up.
async function openByRow(target) {
  let wrapped = false;
  // ponytail: 400-page cap (~4800 rows) only guards against a scroller that never reports BOTTOM.
  for (let i = 0; i < 400; i++) {
    const row = runJs(jsClickRow(target));
    if (row === "AMBIGUOUS") throw new Error("Conversation name is ambiguous");
    if (row === "CLICKED") return true;
    let r = runJs(SCROLL_LIST_PAGE);
    if (r === "NO_SCROLLER") return false;
    if (r === "BOTTOM") {
      // Older rows lazy-load at the bottom: give them a moment before treating it as the end.
      await sleep(1500);
      r = runJs(SCROLL_LIST_PAGE);
    }
    if (r === "BOTTOM") {
      if (wrapped) return false;
      wrapped = true;
      runJs(SCROLL_LIST_TOP);
    }
    await sleep(500);
  }
  return false;
}

// A background tab has no focus and its virtualised list stops rendering new rows.
function hasFocus() {
  return runJs("(function(){return document.hasFocus()?'Y':'N'})()") === "Y";
}

// Raise Chrome and make the Douyin tab the visible one: a background tab has no focus.
const FRONT_TAB_AS = `on run argv
  set needle to item 1 of argv
  tell application "Google Chrome"
    activate
    repeat with w in windows
      set i to 0
      repeat with t in tabs of w
        set i to i + 1
        if (URL of t) contains needle then
          set active tab index of w to i
          set index of w to 1
          return "OK"
        end if
      end repeat
    end repeat
  end tell
  return "NO_TAB"
end run`;

async function ensureFocus(force = false) {
  if (!force && hasFocus()) return true;
  execFileSync("osascript", ["-e", FRONT_TAB_AS, CFG.urlNeedle]);
  await sleep(force ? 1500 : 800);
  return hasFocus();
}

const NO_FOCUS_REASON = "page has no focus (Chrome in background, tab hidden or screen locked)";

// The IM search often hangs, so chats are only ever opened by walking the conversation list.
async function openChat(target) {
  await ensureFocus();
  if (!(await openByRow(target))) {
    const focused = hasFocus();
    return { ok: false, noFocus: !focused, reason: focused ? "not found in the chat list" : NO_FOCUS_REASON };
  }
  const opened = await waitChatOpen(target);
  if (opened.ok) return { ok: true, via: "row" };
  return { ok: false, reason: `opened chat title mismatch (title: ${JSON.stringify(opened.title)})` };
}

// Leave the chat and the search panel so the next target starts from the message list.
async function returnToList() {
  const clickOne = (selector) =>
    `(function(){${clickHelper}const e=document.querySelector(${JSON.stringify(selector)});if(e)click(e);return e?'CLICKED':'NONE'})()`;
  try {
    if (runJs(clickOne('[data-stack-layer="chat"] .StackLayoutStackTitleBarbackBtn')) === "CLICKED") await sleep(500);
    if (runJs(clickOne(".searchSearchInputsearch_cancel")) === "CLICKED") await sleep(300);
    if (runJs(jsSetSearch("")) === "OK") await sleep(500);
  } catch (_) {
    // A subsequent scan or row click checks that the list is present.
  }
}

async function sendTo(target, state) {
  let result;
  try {
    result = await sendToInner(target, state);
    return result;
  } finally {
    // A row-opened chat leaves the list in place; only the search path needs cleanup.
    if (!result || !result.ok || result.via !== "row") await returnToList();
  }
}

async function sendToInner(target, state) {
  const opened = await openChat(target);
  if (!opened.ok) return { ok: false, reason: `open chat: ${opened.reason}`, noFocus: opened.noFocus };
  const via = opened.via;

  const editorReady = await waitFor(
    `(function(){return document.querySelector(${JSON.stringify(S.editor)})?'YES':'NO'})()`,
    (v) => v === "YES",
    6000,
    400
  );
  if (!editorReady) return { ok: false, reason: "chat editor did not appear" };

  const openedPanel = runJs(`(function(){${clickHelper}
    const S=${JSON.stringify(S)};
    const ce=document.querySelector(S.editor);
    if(ce)ce.focus();
    if(!document.querySelector(S.emojiPanel)){
      const b=document.querySelector(S.emojiButton);
      if(!b)return 'NO_BUTTON';
      click(b);
    }
    return 'OK';
  })()`);

  if (openedPanel !== "OK") return { ok: false, reason: `emoji button: ${openedPanel}` };
  const panel = await waitFor(
    `(function(){return document.querySelector(${JSON.stringify(S.emojiPanel)})?'YES':'NO'})()`,
    (v) => v === "YES",
    4000,
    400
  );
  if (!panel) return { ok: false, reason: "emoji panel did not open" };

  if (state.date !== today()) throw Object.assign(new Error("Beijing date changed; start a new run"), { code: "DAY_CHANGED" });
  // A crash after the click cannot be distinguished from a delivered sticker.
  (state.pending ??= []).push(target.name);
  saveState(state);
  const emojiClick = runJs(`(function(){
    const S=${JSON.stringify(S)};
    if(document.title.trim()!==${JSON.stringify(target.name.trim())})return 'CHAT_CHANGED';
    const NAME=${JSON.stringify(CFG.emojiName)};
    const ce=document.querySelector(S.editor);
    if(ce)ce.focus();
    const d=[...document.querySelectorAll(S.emojiItemDesc)].find(e=>(e.textContent||'').trim()===NAME);
    if(!d)return 'NO_ITEM';
    const el=d.closest(S.emojiItem)||d.parentElement;
    el.scrollIntoView({block:'nearest'});
    const imgBox=el.querySelector('.emojiEmojiItemimgBox')||el.querySelector('img');
    if(!imgBox)return 'NO_IMAGE';
    imgBox.click();
    return 'CLICKED';
  })()`);
  if (emojiClick !== "CLICKED") {
    if (["CHAT_CHANGED", "NO_ITEM", "NO_IMAGE"].includes(emojiClick)) {
      clearPending(state, target.name);
      saveState(state);
    }
    return { ok: false, reason: `emoji item: ${emojiClick}` };
  }

  // Clicking the sticker image is the send action itself. Do not verify by
  // counting message nodes: the chat list is virtualised and lags behind.
  return { ok: true, via };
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
  return items.map((item) => ({ ...item, ...classify(item) }))
    .filter(({ name, need }) => need && !duplicates.has(name));
}

function selfTest() {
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
  const ages = [["刚刚", 0], ["28分钟前", 0], ["14:19", 0], ["昨天 10:22", 1], ["前天", 2], ["周日", 1], ["周五", 3], ["周二", 6], ["周一", 7], ["10/02", 17], ["07/17", 94], ["2025/10/26", 358], ["12/31", 292], ["", null], ["???", null]];
  for (const [label, want] of ages) {
    const got = ageDays(label, now);
    if (got !== want) throw new Error(`self-test failed: ageDays(${JSON.stringify(label)}) expected ${want}, got ${got}`);
  }
  const titles = [["mY🌧", "mY🌧", true], ["YyYᰔᩚ", "YyYᰔᩚ", true], ["是啊R^ose", "是啊R^ose ", true], ["YaOoO_h", "YaOoO.h", false], ["", "catbb", false], ["Lindy", "catbb", false], ["🌧", "🌧", true], ["☁", "🌧", false]];
  for (const [title, name, want] of titles) {
    if (titleMatches(title, name) !== want) throw new Error(`self-test failed: titleMatches(${JSON.stringify(title)}, ${JSON.stringify(name)}) expected ${want}`);
  }
  const slot = {};
  if (!takeScheduledSlot(slot) || slot.done !== true) throw new Error("self-test failed: first scheduled run not allowed");
  if (takeScheduledSlot(slot)) throw new Error("self-test failed: second scheduled run allowed");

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
  eq([withinPickWindow(92), withinPickWindow(93), withinPickWindow(null)], [true, false, true], "92-day inclusive boundary");
  eq([parseList({names: ["gray"]}).scheduled, parseList({names: ["gray"], scheduled: true}).scheduled, parseList({names: [12]})], [false, true, null], "saved send mode");
  eq(listTargets([...rows, {...rows[1], avatarSrc: "other"}], new Set(["gray", "lit", "none"])).map(t => t.name), ["lit", "none"], "skip duplicate names and honor checked chats");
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
  eq(legacyScheduleTargets([...rows, { ...rows[1] }], []).map(t => t.name), ["re"], "legacy fallback only sends gray or reigniting and skips duplicates");
  const p = [false, false, false, false];
  eq([applyPickInput(p, "1 3-4"), p], [true, [true, false, true, true]], "toggle range");
  eq([applyPickInput(p, "1"), p], [true, [false, false, true, true]], "toggle off");
  eq([applyPickInput(p, "a"), p], [true, [true, true, true, true]], "all");
  eq([applyPickInput(p, "n"), p], [true, [false, false, false, false]], "none");
  eq([applyPickInput(p, "5"), applyPickInput(p, "0"), applyPickInput(p, "x"), p], [false, false, false, [false, false, false, false]], "bad input ignored");
  console.log(`self-test passed (${cases.length} classification + 4 state + 2 day-key + ${ages.length} age + ${titles.length} title + 2 scheduled-slot + 14 list, mode and cutoff + 11 picker and legacy schedule cases)`);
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
    await pickUi();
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
  const legacy = legacySchedule(scheduled, list);
  if (!legacy && (!list?.names.size || (scheduled && !list.scheduled))) {
    if (!scheduled || dryRun) console.log("没有启用的发送名单。用 --pick 勾选会话并设置发送模式。");
    return;
  }

  const state = loadState();
  if (scheduled && !dryRun) {
    if (!takeScheduledSlot(state)) return;
    saveState(state);
  }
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

async function processTargets({ state, scheduled, list, legacy, only, dryRun }) {
  const alreadySent = sentNames(state);
  const requested = list && [...list.names].filter(name => !only || name === only);
  const pending = (state.pending || []).filter(name => (!only || name === only) && (legacy || list.names.has(name)));
  if (pending.length) {
    console.log(`上次发送结果待核实，今天跳过：${pending.join("、")}`);
    if (!dryRun) process.exitCode = 1;
  }
  if (requested && requested.every(name => alreadySent.has(name) || pending.includes(name))) {
    if (!requested.length) console.log("没有待发送会话。");
    else if (dryRun) console.log("演练结束，未发送贴纸。");
    else if (!pending.length) {
      console.log(`今天已发过，跳过 ${requested.length} 个会话。`);
      state.done = true;
      delete state.failedAt;
      saveState(state);
    }
    return;
  }

  // List mode still walks the picker's 92-day window once, only to find duplicate names:
  // titles cannot tell two same-name chats apart once one is open.
  const { items, ambiguous, partial } = await ensureReady(!legacy);
  if (!legacy && partial) throw new Error("duplicate-name check did not reach the end of the 92-day window");
  const duplicates = ambiguousNames(items, ambiguous);
  const selected = legacy ? legacyScheduleTargets(items, ambiguous) : listTargets(items, list.names, ambiguous);
  const targets = selected.filter(t => (!only || t.name === only) && !pending.includes(t.name));
  const skippedNames = [...duplicates].filter((name) => (legacy || list.names.has(name)) && (!only || name === only));
  if (skippedNames.length) console.log(`同名已跳过：${skippedNames.join("、")}`);

  if (dryRun) {
    for (const t of targets) {
      if (!alreadySent.has(t.name)) console.log(`[待发送] ${t.name}`);
    }
    console.log("演练结束，未发送贴纸。");
    return;
  }
  if (!targets.length) {
    console.log("没有待发送会话。");
    return;
  }

  const results = [];
  log("run start");
  let noFocusStreak = 0;
  let untried = [];
  for (const [idx, target] of targets.entries()) {
    const currentList = loadList();
    if (!legacy && !currentList) throw new Error("send list disappeared or became unreadable mid-run");
    if (!(legacy && legacySchedule(scheduled, currentList))) {
      if (scheduled && !currentList?.scheduled) {
        console.log("定时已关闭，停止发送。");
        break;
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
      result = await sendTo(target, state);
    } catch (error) {
      // Once a click is reserved, abort on an unknown outcome or storage failure.
      if (error.code === "DAY_CHANGED" || state.pending?.includes(target.name)) throw error;
      result = { ok: false, reason: error.message };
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
      results.push({ name: target.name, ok: false, reason: result.reason });
    }
    noFocusStreak = !result.ok && result.noFocus ? noFocusStreak + 1 : 0;
    if (noFocusStreak >= NO_FOCUS_LIMIT) {
      untried = targets.slice(idx + 1).filter((t) => !alreadySent.has(t.name));
      log(`abort: ${NO_FOCUS_LIMIT} targets in a row failed with no page focus; ${untried.length} not tried`);
      break;
    }
  }

  runJs(jsSetSearch(""));

  const sentList = results.filter((r) => r.ok && !r.skipped);
  const skippedList = results.filter((r) => r.skipped);
  const sent = sentList.length;
  const skipped = skippedList.length;
  const failed = results.filter((r) => !r.ok);

  const aborted = untried.length > 0 || noFocusStreak >= NO_FOCUS_LIMIT;
  if (failed.length === 0 && !aborted && !pending.length) {
    state.done = true;
    delete state.failedAt;
  } else {
    state.failedAt = new Date().toISOString();
  }
  saveState(state);
  const summary = `续火花: sent ${sent}, skipped ${skipped}, failed ${failed.length}${aborted ? `, not tried ${untried.length} (aborted: no page focus)` : ""}`;
  console.log(summary);
  const names = (list) => (list.length ? list.map((r) => r.name).join("、") : "无");
  console.log(`已发送 (${sent}): ${names(sentList)}`);
  console.log(`未续火-今天已发过 (${skipped}): ${names(skippedList)}`);
  console.log(`失败 (${failed.length}): ${failed.length ? "" : "无"}`);
  for (const f of failed) console.log(`  FAIL ${f.name}: ${f.reason}`);
  if (aborted) {
    console.log(`中止: 连续 ${NO_FOCUS_LIMIT} 个目标页面没有焦点（Chrome 在后台、标签被切走或锁屏）。未处理 (${untried.length}): ${names(untried)}`);
  }
  notify(summary);
  if (aborted) process.exitCode = 2;
  else if (failed.length > 0) process.exitCode = 1;
}

main().catch((err) => {
  if (err.code === "BUSY") {
    if (!process.argv.includes("--scheduled")) {
      console.error(err.message);
      process.exitCode = 75;
    }
    return;
  }
  log(`fatal: ${err.message}`);
  notify(`续火花失败: ${err.message}`);
  console.error(`fatal: ${err.message}`);
  process.exitCode = 2;
});

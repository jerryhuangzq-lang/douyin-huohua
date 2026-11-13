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

// Module-level so the fatal handler can record the failure after a throw.
let activeState = null;
let activeRun = false;

// One-time copy of the pre-0.2 in-package state; afterwards only STATE_DIR is used.
function migrateLegacyState() {
  try {
    if (path.resolve(LEGACY_STATE_DIR) === STATE_DIR) return;
    if (fs.existsSync(STATE_FILE) || !fs.existsSync(path.join(LEGACY_STATE_DIR, "last-run.json"))) return;
    fs.mkdirSync(STATE_DIR, { recursive: true });
    for (const name of ["last-run.json", "huohua.log"]) {
      const src = path.join(LEGACY_STATE_DIR, name);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(STATE_DIR, name));
    }
    log(`migrated state from ${LEGACY_STATE_DIR}`);
  } catch (_) {
    // Best-effort: a failed copy just means a fresh day, never a crash.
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

function isSent(state, name) {
  const n = String(name).trim();
  return Object.keys(state.sent).some((k) => {
    const key = k.split("|")[0];
    // Older entries stored the whole collapsed row ("name streak time preview").
    return key === n || key.startsWith(n + " ");
  });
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

function loadState() {
  try {
    const state = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    if (state.date === today() && state.sent && typeof state.sent === "object") return state;
  } catch (_) {
    // Missing or corrupt state starts a fresh day.
  }
  return { date: today(), sent: {} };
}

function saveState(state) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + "\n");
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
    const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
    setter.call(inp,${JSON.stringify(text)});
    inp.dispatchEvent(new Event('input',{bubbles:true}));
    return 'OK';
  })()`;
}

// Stop scanning once a whole page of rows was last active more than this many days ago.
const OLD_DAYS = 10;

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

function jsStartScan() {
  return `(function(){${clickHelper}
    const S=${JSON.stringify(S)};
    const first=document.querySelector(S.conversationItem);
    if(!first)return 'NO_ITEMS';
    let sc=first;
    while(sc&&sc!==document.body){
      if(sc.scrollHeight>sc.clientHeight+20)break;
      sc=sc.parentElement;
    }
    if(!sc)return 'NO_SCROLLER';
    window.__huohuaScan={items:{},done:false};
    const collect=()=>{
      [...document.querySelectorAll(S.conversationItem)].forEach(it=>{
        const icon=it.querySelector(S.streakIcon);
        const av=it.querySelector('img:not(.commonStreakicon)');
        const nm=it.querySelector(S.nameText);
        const lines=(it.innerText||'').split('\\n').map(s=>s.trim()).filter(Boolean);
        // innerText's first line can collapse name+streak+time into one string
        // while the drawer is mid-animation; the title node is stable.
        const name=((nm?nm.textContent:lines[0])||'').trim();
        const key=name+'|'+(av?av.src:'');
        const prev=window.__huohuaScan.items[key];
        if(prev&&prev.iconSrc&&!icon)return;
        window.__huohuaScan.items[key]={name,text:it.innerText||'',preview:lines[lines.length-1]||'',iconSrc:icon?icon.src:'',avatarSrc:av?av.src:''};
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
      collect();
    };
    const ageDays=${ageDays.toString()};
    const allOld=()=>{
      const its=[...document.querySelectorAll(S.conversationItem)];
      return its.length>0&&its.every(it=>{
        const t=it.querySelector(S.timeStr);
        const a=ageDays(t?t.textContent:'');
        return a!==null&&a>${OLD_DAYS};
      });
    };
    (async()=>{
      sc.scrollTop=0;
      await settle();
      let top=0;
      for(;;){
        if(allOld())break;
        top+=sc.clientHeight||600;
        sc.scrollTop=top;
        await settle();
        if(sc.scrollTop+sc.clientHeight>=sc.scrollHeight-2){
          // The list lazy-loads older rows at the bottom; only finish once the height stops growing.
          const h=sc.scrollHeight;
          await sleep(1000);
          if(sc.scrollHeight===h)break;
        }
      }
      window.__huohuaScan.done=true;
    })();
    return 'STARTED';
  })()`;
}

async function scanAll() {
  await ensureFocus(); // a background tab throttles the in-page scan timers
  await returnToList();
  runJs(jsStartScan());
  const done = await waitFor(
    `(function(){return window.__huohuaScan&&window.__huohuaScan.done?'YES':'NO'})()`,
    (v) => v === "YES",
    150000,
    500
  );
  if (!done) throw new Error("conversation list scan timed out");
  const raw = runJs(`(function(){return JSON.stringify(Object.values(window.__huohuaScan.items))})()`);
  const items = JSON.parse(raw);
  if (items.length === 0) throw new Error("conversation scan found no rows");
  runJs(`(function(){const S=${JSON.stringify(S)};const it=document.querySelector(S.conversationItem);let a=it;while(a&&a!==document.body){if(a.scrollHeight>a.clientHeight+20)break;a=a.parentElement}if(a)a.scrollTop=0;return 'OK'})()`);
  return items;
}

async function ensureReady() {
  let probe = "";
  try {
    probe = runJs("(function(){return location.href})()");
  } catch (_) {
    probe = "";
  }
  if (!probe || probe.includes("__NO_TAB__") || probe.includes("__NO_WINDOW__")) {
    execFileSync("open", ["-a", "Google Chrome", CFG.url]);
    await sleep(5000);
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

  return scanAll();
}

function jsClickTarget(target) {
  return `(function(){${clickHelper}
    const NAME=${JSON.stringify(target.name)};
    const norm=s=>(s||'').replace(/[^\\p{L}\\p{N}]/gu,'').toLowerCase();
    // Search results are a 联系人 group and a 群聊 group; every row has a 发消息 button that
    // opens the chat. Streaks exist in group chats too, so both count: contacts first, and
    // the row's full name must match (exact, else letters/digits only).
    const rank=g=>((g.querySelector('.SearchPanelgrouptitle')||{}).textContent||'').trim()==='联系人'?0:((g.querySelector('.SearchPanelgrouptitle')||{}).textContent||'').trim()==='群聊'?1:2;
    const groups=[...document.querySelectorAll('.SearchPanelgroupbox')].filter(g=>rank(g)<2).sort((a,b)=>rank(a)-rank(b));
    if(!groups.length)return 'NOT_FOUND';
    const rows=groups.flatMap(g=>[...g.querySelectorAll('.SearchPanelitembox')]);
    const titleOf=r=>((r.querySelector('.SearchPanelitemtitle')||{}).textContent||'').trim();
    const row=rows.find(r=>titleOf(r)===NAME)||rows.find(r=>norm(NAME)!==''&&norm(titleOf(r))===norm(NAME));
    if(!row)return 'NOT_FOUND';
    const btn=row.querySelector('.SearchPanelitemchat_btn');
    if(!btn)return 'NOT_FOUND';
    click(btn);
    return 'CLICKED';
  })()`;
}

// Fallback when the IM search is broken (it sometimes returns nothing until the page is
// refreshed): the chat is still in the first page of the conversation list, so click its row.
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
    const it=[...document.querySelectorAll(S.conversationItem)].find(x=>nameOf(x)===NAME);
    if(!it)return 'NOT_FOUND';
    it.scrollIntoView({block:'center'});
    click(it);
    return 'CLICKED';
  })()`;
}

const JS_PANEL_TITLES = `(function(){return [...document.querySelectorAll('.SearchPanelgroupbox')].map(g=>((g.querySelector('.SearchPanelgrouptitle')||{}).textContent||'').trim()+': '+[...g.querySelectorAll('.SearchPanelitemtitle')].map(r=>(r.textContent||'').trim()).join(' / ')).join(' || ')})()`;

const JS_CLICK_ANY_ROW =`(function(){${clickHelper}const it=document.querySelector(${JSON.stringify(S.conversationItem)});if(!it)return 'NO_ROW';click(it);return 'CLICKED'})()`;

const SCROLL_LIST_TOP =`(function(){const S=${JSON.stringify(S)};let a=document.querySelector(S.conversationItem);while(a&&a!==document.body){if(a.scrollHeight>a.clientHeight+20)break;a=a.parentElement}if(a)a.scrollTop=0;return 'OK'})()`;

// Scroll the conversation list one page down: MOVED, BOTTOM (could not move) or NO_SCROLLER.
const SCROLL_LIST_PAGE =`(function(){const S=${JSON.stringify(S)};let a=document.querySelector(S.conversationItem);while(a&&a!==document.body){if(a.scrollHeight>a.clientHeight+20)break;a=a.parentElement}if(!a||a===document.body)return 'NO_SCROLLER';const b=a.scrollTop;a.scrollTop=b+(a.clientHeight||600);return a.scrollTop>b+1?'MOVED':'BOTTOM'})()`;

const normName = (s) => String(s || "").replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();

// The full-page chat sets document.title to the open chat's name ("" when none is open).
function titleMatches(title, name) {
  const t = String(title || "").trim();
  const n = String(name || "").trim();
  return t !== "" && (t === n || (normName(n) !== "" && normName(t) === normName(n)));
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
  // ponytail: fixed 20-page cap (scan stops at ~10-day-old rows, a few pages); derive from scan if lists grow.
  for (let i = 0; i < 20; i++) {
    if (runJs(jsClickRow(target)) === "CLICKED") return true;
    const r = runJs(SCROLL_LIST_PAGE);
    if (r === "NO_SCROLLER") return false;
    if (r === "BOTTOM") {
      if (wrapped) return false;
      wrapped = true;
      runJs(SCROLL_LIST_TOP);
    }
    await sleep(500);
  }
  return false;
}

// Symbols and emoji break the IM search: search the longest letters/digits run only.
function searchKey(name) {
  const parts = String(name).match(/[\p{L}\p{N}]+/gu) || [];
  return parts.reduce((best, p) => (p.length > best.length ? p : best), "") || String(name);
}

// The IM search only reacts while the page has focus; a background Chrome shows no results.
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

// Why opening a chat failed: tells "page has no focus" apart from "no such contact".
function openFailure(panelSeen, focused) {
  if (!focused) return { reason: "page has no focus (Chrome in background, tab hidden or screen locked)", noFocus: true };
  if (!panelSeen) return { reason: "search returned no results", noFocus: false };
  return { reason: "no contact or group with this name in search results", noFocus: false };
}

async function openChat(target) {
  await ensureFocus();
  let mismatch = "";
  if (await openByRow(target)) {
    const opened = await waitChatOpen(target);
    if (opened.ok) return { ok: true, via: "row" };
    mismatch = opened.title;
  }
  // Fallback: the IM search (slower; the row was not found or did not open the right chat).
  await returnToList();
  let panelSeen = false;
  let seen = ""; // names the search panel showed on a miss, kept in the failure reason for debugging
  for (let attempt = 0; attempt < 3; attempt++) {
    await ensureFocus(attempt > 0);
    // Click the search box first, then type the name.
    runJs(`(function(){${clickHelper}const i=[...document.querySelectorAll('input')].find(x=>x.placeholder==='搜索');if(!i)return 'NO_SEARCH';click(i);i.focus();return 'OK'})()`);
    await sleep(400);
    runJs(jsSetSearch(searchKey(target.name)));
    panelSeen =
      (await waitFor(
        `(function(){return document.querySelectorAll('.SearchPanelgroupbox').length})()`,
        (v) => Number(v) > 0,
        3000,
        300
      )) !== null;
    if (panelSeen) {
      // Only the first page of search results is checked; no scrolling on a miss.
      for (let i = 0; i < 3; i++) {
        if (runJs(jsClickTarget(target)) === "CLICKED") {
          const opened = await waitChatOpen(target);
          if (opened.ok) return { ok: true, via: "search" };
          const rowNote = mismatch ? `; row opened title ${JSON.stringify(mismatch)}` : "";
          return { ok: false, reason: `opened chat title mismatch (title: ${JSON.stringify(opened.title)}${rowNote})` };
        }
        await sleep(400);
      }
      seen = runJs(JS_PANEL_TITLES).slice(0, 200);
      break;
    }
    // A stuck search recovers once any chat has been opened: leave the search, open the first
    // chat in the list (nothing is sent), then go back to the search box on the next attempt.
    await returnToList();
    runJs(JS_CLICK_ANY_ROW);
    await sleep(800);
  }
  const focused = hasFocus();
  if (mismatch) seen = `row opened title ${JSON.stringify(mismatch)}${seen ? "; " + seen : ""}`;
  const failure = openFailure(panelSeen, focused);
  return { ok: false, ...failure, reason: seen ? `${failure.reason} (saw: ${seen})` : failure.reason };
}

// Leave the chat and the search panel so the next target starts from the message list.
async function returnToList() {
  const clickOne = (selector) =>
    `(function(){${clickHelper}const e=document.querySelector(${JSON.stringify(selector)});if(e)click(e);return e?'CLICKED':'NONE'})()`;
  try {
    runJs(clickOne('[data-stack-layer="chat"] .StackLayoutStackTitleBarbackBtn'));
    await sleep(500);
    runJs(clickOne(".searchSearchInputsearch_cancel"));
    await sleep(300);
    runJs(jsSetSearch(""));
  } catch (_) {
    // Next openChat sets the search text again; a failed reset is not fatal.
  }
  await sleep(500);
}

async function sendTo(target) {
  let result;
  try {
    result = await sendToInner(target);
    return result;
  } finally {
    // A row-opened chat leaves the list in place; only the search path needs cleanup.
    if (!result || !result.ok || result.via !== "row") await returnToList();
  }
}

async function sendToInner(target) {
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

  runJs(`(function(){${clickHelper}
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

  const panel = await waitFor(
    `(function(){return document.querySelector(${JSON.stringify(S.emojiPanel)})?'YES':'NO'})()`,
    (v) => v === "YES",
    4000,
    400
  );
  if (!panel) return { ok: false, reason: "emoji panel did not open" };

  const title = runJs("(function(){return document.title})()");
  if (!titleMatches(title, target.name)) return { ok: false, reason: `chat changed before send (title: ${JSON.stringify(title)})` };

  const emojiClick = runJs(`(function(){
    const S=${JSON.stringify(S)};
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
  if (emojiClick !== "CLICKED") return { ok: false, reason: `emoji item: ${emojiClick}` };

  // Clicking the sticker image is the send action itself. Do not verify by
  // counting message nodes: the chat list is virtualised and lags behind.
  await sleep(800);
  return { ok: true, via };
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
  const st = { sent: { "catbb|u": 1, "adee_7 🎀 何蓝天 5 天后消失|u": 2, "Yuy_1res 重燃中 1/3|u": 3 } };
  if (!isSent(st, "catbb")) throw new Error("self-test failed: exact name not matched");
  if (!isSent(st, "adee_7 🎀 何蓝天")) throw new Error("self-test failed: legacy collapsed key not matched");
  if (!isSent(st, "Yuy_1res")) throw new Error("self-test failed: legacy key with same prefix not matched");
  if (isSent(st, "Yuy")) throw new Error("self-test failed: prefix collision");
  if (dayKey(new Date("2026-10-17T15:59:00Z")) !== "2026-10-17") throw new Error("self-test failed: Beijing day boundary (before midnight)");
  if (dayKey(new Date("2026-10-17T16:00:00Z")) !== "2026-10-18") throw new Error("self-test failed: Beijing day boundary (midnight)");
  const now = new Date(2026, 9, 19, 12, 0); // Monday
  const ages = [["刚刚", 0], ["28分钟前", 0], ["14:19", 0], ["昨天 10:22", 1], ["前天", 2], ["周日", 1], ["周五", 3], ["周二", 6], ["周一", 7], ["10/02", 17], ["07/17", 94], ["2025/10/26", 358], ["12/31", 292], ["", null], ["???", null]];
  for (const [label, want] of ages) {
    const got = ageDays(label, now);
    if (got !== want) throw new Error(`self-test failed: ageDays(${JSON.stringify(label)}) expected ${want}, got ${got}`);
  }
  if (!openFailure(true, false).noFocus || openFailure(false, true).noFocus || openFailure(true, true).noFocus) {
    throw new Error("self-test failed: openFailure noFocus flag");
  }
  if (!/no results/.test(openFailure(false, true).reason) || !/no contact or group/.test(openFailure(true, true).reason)) {
    throw new Error("self-test failed: openFailure reasons");
  }
  const titles = [["mY🌧", "mY🌧", true], ["YyYᰔᩚ", "YyYᰔᩚ", true], ["是啊R^ose", "是啊R^ose ", true], ["YaOoO_h", "YaOoO.h", true], ["", "catbb", false], ["Lindy", "catbb", false], ["🌧", "🌧", true], ["☁", "🌧", false]];
  for (const [title, name, want] of titles) {
    if (titleMatches(title, name) !== want) throw new Error(`self-test failed: titleMatches(${JSON.stringify(title)}, ${JSON.stringify(name)}) expected ${want}`);
  }
  const slot = {};
  if (!takeScheduledSlot(slot) || slot.done !== true) throw new Error("self-test failed: first scheduled run not allowed");
  if (takeScheduledSlot(slot)) throw new Error("self-test failed: second scheduled run allowed");
  console.log(`self-test passed (${cases.length} classification + 4 state + 2 day-key + ${ages.length} age + 3 open-failure + ${titles.length} title + 2 scheduled-slot cases)`);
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
  // Only commands that touch state migrate it; --version/--self-test/usage do no state I/O.
  if (["--mark-failed", "--mark-sent", "--dry-run", "--run"].some((f) => args.includes(f))) {
    migrateLegacyState();
  }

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
    for (const name of names) state.sent[`${name}|`] = new Date().toISOString();
    saveState(state);
    console.log(`marked ${names.size} failed-verification chats as sent today`);
    return;
  }

  if (args.includes("--mark-sent")) {
    const names = args
      .slice(args.indexOf("--mark-sent") + 1)
      .filter((a) => !a.startsWith("--"));
    const state = loadState();
    for (const name of names) state.sent[`${name}|`] = new Date().toISOString();
    saveState(state);
    console.log(`marked ${names.length} as sent today`);
    return;
  }

  const dryRun = args.includes("--dry-run");
  const hasRun = args.includes("--run");
  if (!dryRun && !hasRun) {
    console.log("usage: huohua.js --dry-run | --run | --self-test | --version | --mark-sent NAME... | --mark-failed [--only NAME]");
    process.exitCode = 64;
    return;
  }

  const onlyIdx = args.indexOf("--only");
  const only = onlyIdx >= 0 ? args[onlyIdx + 1] : (args.find((a) => a.startsWith("--only=")) || "").split("=")[1] || null;

  const state = loadState();
  activeState = state;

  // launchd fires this every 10 min (and on wake); a scheduled run claims the
  // day up front, so success or failure, later ticks are no-ops.
  if (hasRun && !dryRun && args.includes("--scheduled")) {
    if (!takeScheduledSlot(state)) return;
    saveState(state);
  }
  activeRun = !dryRun;

  const items = await ensureReady();
  let targets = items
    .map((item) => ({ ...item, ...classify(item) }))
    .filter((item) => item.need);

  if (only) {
    // --force: ignore the flame state; a name the scan never reached is still tried via row walk / search.
    const force = args.includes("--force");
    const pool = force ? items.map((item) => ({ ...item, ...classify(item) })) : targets;
    const norm = (s) => String(s || "").trim().toLowerCase();
    const exact = pool.filter((t) => norm(t.name) === norm(only));
    targets = exact.length > 0 ? exact : pool.filter((t) => norm(t.name).includes(norm(only)));
    if (targets.length === 0 && force) targets = [{ name: only, avatarSrc: "" }];
    if (targets.length === 0) {
      console.log(`no target matching "${only}" (need gray flame or 重燃中)`);
      return;
    }
  }

  if (dryRun) {
    if (targets.length === 0) {
      console.log("no targets (gray flame or 重燃中)");
      return;
    }
    for (const t of targets) {
      const tag = [t.gray ? "gray" : "", t.reignite ? "reignite" : ""].filter(Boolean).join("+");
      console.log(`[${tag}] ${t.name} — ${t.preview}`);
    }
    return;
  }

  const results = [];
  log("run start");
  let noFocusStreak = 0;
  let untried = [];
  for (const [idx, target] of targets.entries()) {
    const key = keyOf(target);
    if (isSent(state, target.name)) {
      log(`skip ${target.name}: already sent today`);
      results.push({ name: target.name, ok: true, skipped: true });
      continue;
    }
    try {
      const result = await sendTo(target);
      if (result.ok) {
        state.sent[key] = new Date().toISOString();
        saveState(state);
        log(`ok ${target.name}`);
        results.push({ name: target.name, ok: true });
      } else {
        log(`fail ${target.name}: ${result.reason}`);
        results.push({ name: target.name, ok: false, reason: result.reason });
      }
      noFocusStreak = !result.ok && result.noFocus ? noFocusStreak + 1 : 0;
    } catch (err) {
      log(`fail ${target.name}: ${err.message}`);
      results.push({ name: target.name, ok: false, reason: err.message });
      noFocusStreak = 0;
    }
    if (noFocusStreak >= NO_FOCUS_LIMIT) {
      untried = targets.slice(idx + 1).filter((t) => !isSent(state, t.name));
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
  if (failed.length === 0 && !aborted) {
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
  if (activeRun && activeState) {
    activeState.failedAt = new Date().toISOString();
    saveState(activeState);
  }
  log(`fatal: ${err.message}`);
  notify(`续火花失败: ${err.message}`);
  console.error(`fatal: ${err.message}`);
  process.exitCode = 2;
});

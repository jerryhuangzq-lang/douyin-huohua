"use strict";

const { execFileSync } = require("child_process");
const path = require("path");
const { loadConfig, saveState, clearPending, takeScheduledSlot, releaseScheduledSlot, today, log } = require("./state");

const CFG = loadConfig();
const S = CFG.selectors;
const AS_SCRIPT = path.resolve(__dirname, "../chrome-js.applescript");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Stop scanning once a whole page of rows was last active more than this many days ago.
const OLD_DAYS = 10;
const PICK_DAYS = 92;
const PICK_SCAN_MS = 300000;

// Abort a run after this many targets in a row failed because the page had no focus.
const NO_FOCUS_LIMIT = 3;
const NO_FOCUS_REASON = "page has no focus (Chrome in background, tab hidden or screen locked)";

const clickHelper =
  "const click=(el)=>{for(const ev of ['pointerdown','mousedown','pointerup','mouseup','click'])el.dispatchEvent(new MouseEvent(ev,{bubbles:true,cancelable:true,view:window}))};";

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

async function waitFor(js, ok, timeoutMs, intervalMs, onError) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = runJs(js);
      if (ok(value)) return value;
    } catch (error) {
      onError?.(error);
      // AppleScript can fail while Chrome or the page is still loading.
    }
    await sleep(intervalMs);
  }
  return null;
}

function jsSetSearch(text) {
  return `(function(){
    const S=${JSON.stringify(S)};
    const inp=document.querySelector(S.searchInput);
    if(!inp)return 'NO_SEARCH';
    if(inp.value===${JSON.stringify(text)})return 'UNCHANGED';
    const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
    setter.call(inp,${JSON.stringify(text)});
    inp.dispatchEvent(new Event('input',{bubbles:true}));
    return 'OK';
  })()`;
}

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
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const week = s.match(/^(?:周|星期)([日一二三四五六])/);
  if (week) return (todayMidnight.getDay() - "日一二三四五六".indexOf(week[1]) + 7) % 7 || 7;
  let m = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (m) return Math.round((todayMidnight - new Date(+m[1], m[2] - 1, +m[3])) / day);
  m = s.match(/^(\d{1,2})[\/-](\d{1,2})/);
  if (m) {
    let d = new Date(todayMidnight.getFullYear(), m[1] - 1, +m[2]);
    if (d > todayMidnight) d = new Date(todayMidnight.getFullYear() - 1, m[1] - 1, +m[2]);
    return Math.round((todayMidnight - d) / day);
  }
  return null;
}

// Serialised into the page, so cutoff must be passed explicitly without closing over Node constants.
function withinPickWindow(age, cutoff) {
  if (!Number.isFinite(cutoff)) throw new TypeError("withinPickWindow requires a finite numeric cutoff");
  return age === null || age <= cutoff;
}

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
    const id=(window.__huohuaScanId=(window.__huohuaScanId||0)+1);
    const stale=()=>window.__huohuaScanId!==id;
    const scan=(window.__huohuaScan={items:Object.create(null),order:[],done:false,partial:false,ambiguous:Object.create(null),slots:Object.create(null),normNames:Object.create(null)});
    const withinPickWindow=${withinPickWindow.toString()};
    const ageDays=${ageDays.toString()};
    const normalizeTitle=${normalizeTitle.toString()};
    const cutoff=${full ? PICK_DAYS : OLD_DAYS};
    const deadline=Date.now()+${full ? PICK_SCAN_MS : 140000};
    const collect=()=>{
      if(stale())return;
      const scTop=sc.getBoundingClientRect().top;
      [...document.querySelectorAll(S.conversationItem)].forEach(it=>{
        const icon=it.querySelector(S.streakIcon);
        const av=[...it.querySelectorAll('img')].find(img=>!img.matches(S.streakIcon));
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
        const ys=(scan.slots[name]??=[]);
        if(!ys.some(v=>Math.abs(v-y)<=30))ys.push(y);
        if(ys.length>1)scan.ambiguous[name]=true;
        // titleMatches collapses whitespace, so chats differing only in whitespace cannot be told apart once opened.
        const nk=normalizeTitle(name);
        const rawGroup=(scan.normNames[nk]??=Object.create(null));
        rawGroup[name]=true;
        const raws=Object.keys(rawGroup);
        if(raws.length>1)raws.forEach(r=>{scan.ambiguous[r]=true});
        const age=ageDays(it.querySelector(S.timeStr)?.textContent);
        if(${full}&&!withinPickWindow(age,cutoff))return;
        // Keyed by name alone (order keeps list position: numeric names would sort first as object keys): a late-loading avatar must not turn one chat into two items.
        // Real same-name chats are caught by the offset check above.
        const key=name;
        const prev=scan.items[key];
        if(!prev)scan.order.push(key);
        if(prev&&prev.iconSrc&&!icon)return;
        scan.items[key]={name,text:it.innerText||'',preview:lines[lines.length-1]||'',iconSrc:icon?icon.src:'',avatarSrc:av?av.src:'',age};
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
      if(stale())return;
      let prev=sig(),same=0;
      for(let i=0;i<12&&same<2;i++){
        await sleep(350);
        if(stale())return;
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
      if(stale())return;
      let top=0;
      while(Date.now()<deadline){
        if(stale())return;
        if(allOld()){
          scan.done=true;
          return;
        }
        // Step from where the list really is: scrollTop is clamped at the bottom, and a
        // running total would jump past rows that lazy-load there.
        top=sc.scrollTop+(sc.clientHeight||600);
        sc.scrollTop=top;
        await settle();
        if(stale())return;
        if(sc.scrollTop+sc.clientHeight>=sc.scrollHeight-2){
          // The list lazy-loads older rows at the bottom; only finish once the height stops growing.
          const h=sc.scrollHeight;
          await sleep(1000);
          if(stale())return;
          if(sc.scrollHeight===h){
            scan.done=true;
            return;
          }
        }
      }
      if(stale())return;
      scan.partial=true;
      scan.done=true;
    })();
    return 'STARTED';
  })()`;
}

const JS_SCAN_RESULT = `(function(){const scan=window.__huohuaScan;return JSON.stringify({items:scan.order.map(k=>scan.items[k]),partial:scan.partial,ambiguous:Object.keys(scan.ambiguous)})})()`;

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
  const raw = runJs(JS_SCAN_RESULT);
  const scan = JSON.parse(raw);
  runJs(SCROLL_LIST_TOP);
  return scan;
}

async function ensureMessagesReady(onStage) {
  const reportPermissionFailure = onStage && ((error) => {
    const details = `${error.message}
${error.stderr || ""}`;
    if (/-1743|not authorized to send Apple events|Executing JavaScript through AppleScript is turned off/i.test(details)) {
      throw error;
    }
  });
  onStage?.("chrome");
  let probe = "";
  try {
    probe = runJs("(function(){return location.href})()");
  } catch (error) {
    reportPermissionFailure?.(error);
    probe = "";
  }
  if (!probe || probe.includes("__NO_TAB__") || probe.includes("__NO_WINDOW__")) {
    execFileSync("open", ["-a", "Google Chrome", CFG.url]);
  }

  onStage?.("messages");
  // The full-page chat (CFG.url) has no drawer to open: it is ready once its search box exists.
  const imEntry = `(function(){return document.querySelector(${JSON.stringify(S.searchInput)})?'YES':'NO'})()`;
  let entry = await waitFor(imEntry, (v) => v === "YES", 20000, 1000, reportPermissionFailure);
  if (!entry) {
    // A cold Chrome start or a discarded tab can take far longer than 20 s; one
    // reload wakes it instead of failing the whole day.
    try {
      runJs("(function(){location.reload();return 'OK'})()");
    } catch (_) {
      // No douyin tab (yet); the second wait below covers the cold-start path.
    }
    entry = await waitFor(imEntry, (v) => v === "YES", 60000, 1500, reportPermissionFailure);
  }
  if (!entry) throw new Error("douyin chat page not loaded or not logged in (no search box)");

  await ensureFocus();

  const ready = await waitFor(
    `(function(){return document.querySelectorAll(${JSON.stringify(S.conversationItem)}).length>0?'YES':'NO'})()`,
    (v) => v === "YES",
    30000,
    700,
    reportPermissionFailure
  );
  if (!ready) throw new Error("private message list is empty (not logged in or failed to load)");

}

async function ensureReady(full = false, onStage) {
  await ensureMessagesReady(onStage);
  onStage?.("scan");
  return scanAll(full);
}

// Douyin serves one avatar from several CDN hosts (p3/p11/p26) with varying query strings;
// only the image key in the path identifies it.
function avatarId(src) {
  const raw = String(src || "");
  const p = raw.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, "").split(/[?#]/)[0];
  return p.slice(p.lastIndexOf("/") + 1).split("~")[0] || raw;
}

function jsClickRow(target) {
  return `(function(){${clickHelper}
    const S=${JSON.stringify(S)};
    const NAME=${JSON.stringify(target.name)};
    const AVATAR=${JSON.stringify(target.avatarSrc || "")};
    const normalizeTitle=${normalizeTitle.toString()};
    const avatarId=${avatarId.toString()};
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
    if(AVATAR){
      const normalized=normalizeTitle(NAME);
      const sameName=[...document.querySelectorAll(S.conversationItem)].filter(x=>normalizeTitle(nameOf(x))===normalized);
      if(sameName.length!==1)return 'AMBIGUOUS';
      const avatar=[...it.querySelectorAll('img')].find(x=>!x.matches(S.streakIcon));
      if(!avatar||avatarId(avatar.src)!==avatarId(AVATAR))return 'AVATAR_MISMATCH '+(avatar?avatar.src:'');
    }
    it.scrollIntoView({block:'center'});
    click(it);
    return 'CLICKED';
  })()`;
}

const SCROLL_LIST_TOP = `(function(){const S=${JSON.stringify(S)};let a=document.querySelector(S.conversationItem);while(a&&a!==document.body){if(a.scrollHeight>a.clientHeight+20)break;a=a.parentElement}if(a)a.scrollTop=0;return 'OK'})()`;

// Scroll the conversation list one page down: MOVED, BOTTOM (could not move) or NO_SCROLLER.
const SCROLL_LIST_PAGE = `(function(){const S=${JSON.stringify(S)};let a=document.querySelector(S.conversationItem);while(a&&a!==document.body){if(a.scrollHeight>a.clientHeight+20)break;a=a.parentElement}if(!a||a===document.body)return 'NO_SCROLLER';const b=a.scrollTop;a.scrollTop=b+(a.clientHeight||600);return a.scrollTop>b+1?'MOVED':'BOTTOM'})()`;

function normalizeTitle(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

// The full-page chat sets document.title to the open chat's name.
function titleMatches(title, name) {
  return Boolean(name) && normalizeTitle(title) === normalizeTitle(name);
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

// The first mounted row (top to bottom) whose name is still due: {due}, else {old} when every
// mounted row is past the picker window, else {}.
function jsFirstDue(names) {
  return `(function(){
    const S=${JSON.stringify(S)};
    const NAMES=new Set(${JSON.stringify(names)});
    const ageDays=${ageDays.toString()};
    const withinPickWindow=${withinPickWindow.toString()};
    const nameOf=x=>{
      const nm=x.querySelector(S.nameText);
      const lines=(x.innerText||'').split('\\n').map(s=>s.trim()).filter(Boolean);
      return ((nm?nm.textContent:lines[0])||'').trim();
    };
    // A virtualised list can recycle row nodes out of DOM order: go by on-screen position.
    const rows=[...document.querySelectorAll(S.conversationItem)]
      .sort((a,b)=>a.getBoundingClientRect().top-b.getBoundingClientRect().top);
    const hit=rows.find(x=>NAMES.has(nameOf(x)));
    if(hit)return JSON.stringify({due:nameOf(hit)});
    const old=rows.length>0&&rows.every(x=>!withinPickWindow(ageDays(x.querySelector(S.timeStr)?.textContent),${PICK_DAYS}));
    return JSON.stringify(old?{old:true}:{});
  })()`;
}

// Walk the list down from the current position to the next row still due. Chats are sent in
// screen order, which changes every day; the saved list's order does not matter. Returns the
// name, or null at the bottom or once a whole page is older than the picker window.
async function nextDueName(names) {
  // 400-page cap (~4800 rows) only guards against a scroller that never reports BOTTOM.
  for (let i = 0; i < 400; i++) {
    const found = JSON.parse(runJs(jsFirstDue(names)));
    if (found.due !== undefined) return found.due;
    if (found.old) return null;
    let r = runJs(SCROLL_LIST_PAGE);
    if (r === "NO_SCROLLER") return null;
    if (r === "BOTTOM") {
      // Older rows lazy-load at the bottom: give them a moment before treating it as the end.
      await sleep(1500);
      r = runJs(SCROLL_LIST_PAGE);
      if (r !== "MOVED") return null;
    }
    await sleep(500);
  }
  return null;
}

// Fast-path queue: walk the list from the top and hand out each saved friend when the walk
// reaches their row. One second pass from the top catches chats that jumped above the walk
// (a new message mid-run) or rows that lazy-loaded late. Whoever is never reached stays in rest().
function walkDue(targets) {
  const due = new Map(targets.map((t) => [t.name, t]));
  let passes = 0;
  let focusLost = false;
  const toTop = async () => {
    passes++;
    runJs(SCROLL_LIST_TOP);
    await sleep(500);
  };
  return {
    async next() {
      if (!due.size) return null;
      if (!(await ensureFocus())) {
        focusLost = true;
        return null;
      }
      if (!passes) await toTop();
      let name = await nextDueName([...due.keys()]);
      if (name === null && passes < 2) {
        await toTop();
        name = await nextDueName([...due.keys()]);
      }
      if (name === null || !due.has(name)) {
        if (!hasFocus()) focusLost = true;
        return null;
      }
      const target = due.get(name);
      due.delete(name);
      return { ...target, onScreen: true };
    },
    rest: () => [...due.values()],
    focusLost: () => focusLost,
  };
}

// Rows are clicked in scan order (top to bottom), so the list is not reset between targets:
// the next target is on screen or further down. A sent chat jumps to the top and only shifts
// rows above the remaining targets. At the bottom, restart from the top once, then give up.
// A target the walk just found (onScreen) gets one click attempt: if its row moved away,
// walking the whole list for it would scroll on into years-old chats.
async function openByRow(target) {
  let wrapped = false;
  // 400-page cap (~4800 rows) only guards against a scroller that never reports BOTTOM.
  for (let i = 0; i < 400; i++) {
    const row = runJs(jsClickRow(target));
    if (row === "AMBIGUOUS") throw new Error("Conversation name is ambiguous; refresh the saved list");
    if (String(row).startsWith("AVATAR_MISMATCH")) {
      log(`avatar mismatch ${target.name}: saved ${target.avatarSrc} now ${String(row).slice(16) || "none"}`);
      throw Object.assign(new Error("Saved conversation identity no longer matches; refresh the saved list"), { code: "IDENTITY_STALE" });
    }
    if (row === "CLICKED") return true;
    // Scrolling here would move the walk past other due rows on this page.
    if (target.onScreen) return false;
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

// Raise Chrome and make the Douyin tab the visible one, matching chrome-js.applescript's tab order.
const FRONT_TAB_AS = `on run argv
  set needle to item 1 of argv
  tell application "Google Chrome"
    activate
    try
      if (count of windows) > 0 then
        set frontURL to URL of active tab of front window as text
        if frontURL contains needle then return "OK"
      end if
    end try
    repeat with w in windows
      set i to 0
      repeat with t in tabs of w
        set i to i + 1
        set tabURL to ""
        try
          set tabURL to URL of t as text
        end try
        if tabURL contains needle then
          set active tab index of w to i
          set index of w to 1
          return "OK"
        end if
      end repeat
    end repeat
  end tell
  return "NO_TAB"
end run`;

// Right after the app's 立即发送 click Chrome can take over a second to come forward, so a
// failed raise is retried once with a longer wait before the page counts as unfocused.
async function ensureFocus() {
  if (hasFocus()) return true;
  for (const wait of [800, 1500]) {
    execFileSync("osascript", ["-e", FRONT_TAB_AS, CFG.urlNeedle]);
    await sleep(wait);
    if (hasFocus()) return true;
  }
  return false;
}

function focusTabByUrl(url) {
  execFileSync("osascript", ["-e", FRONT_TAB_AS, url]);
}

function openUrlInChrome(url) {
  execFileSync("/usr/bin/open", ["-a", "Google Chrome", url]);
}

// Chats are only ever opened by walking the conversation list; IM search often hangs.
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

// Leave any stacked chat view and clear the search box so scans start from the clean message list.
async function returnToList() {
  const clickOne = (selector) =>
    `(function(){${clickHelper}const e=document.querySelector(${JSON.stringify(selector)});if(e)click(e);return e?'CLICKED':'NONE'})()`;
  try {
    if (runJs(clickOne(S.chatBackButton)) === "CLICKED") await sleep(500);
    if (runJs(clickOne(S.searchCancelButton)) === "CLICKED") await sleep(300);
    if (runJs(jsSetSearch("")) === "OK") await sleep(500);
  } catch (_) {
    // A subsequent scan or row click checks that the list is present.
  }
}

async function sendTo(target, state, options) {
  let result;
  try {
    result = await sendToInner(target, state, options);
    return result;
  } finally {
    // A row-opened chat leaves the list in place; only unexpected/non-row paths need cleanup.
    if (!result || !result.ok || result.via !== "row") await returnToList();
  }
}

async function sendToInner(target, state, { scheduled = false } = {}) {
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
  // Claim the scheduled day at the same disk write as pending so a crash after
  // the click skips further checks, while a save failure aborts with zero clicks.
  const claimedDay = scheduled && takeScheduledSlot(state);
  (state.pending ??= []).push(target.name);
  try {
    saveState(state);
  } catch (error) {
    clearPending(state, target.name);
    if (claimedDay) releaseScheduledSlot(state);
    error.abortRun = true;
    throw error;
  }
  const emojiClick = runJs(`(function(){
    const S=${JSON.stringify(S)};
    if(document.title.replace(/\\s+/g,' ').trim()!==${JSON.stringify(normalizeTitle(target.name))})return 'CHAT_CHANGED';
    const NAME=${JSON.stringify(CFG.emojiName)};
    const ce=document.querySelector(S.editor);
    if(ce)ce.focus();
    const d=[...document.querySelectorAll(S.emojiItemDesc)].find(e=>(e.textContent||'').trim()===NAME);
    if(!d)return 'NO_ITEM';
    const el=d.closest(S.emojiItem)||d.parentElement;
    el.scrollIntoView({block:'nearest'});
    const imgBox=el.querySelector(S.emojiItemImage)||el.querySelector('img');
    if(!imgBox)return 'NO_IMAGE';
    imgBox.click();
    return 'CLICKED';
  })()`);
  if (emojiClick !== "CLICKED") {
    if (["CHAT_CHANGED", "NO_ITEM", "NO_IMAGE"].includes(emojiClick)) {
      clearPending(state, target.name);
      if (claimedDay) releaseScheduledSlot(state);
      try {
        saveState(state);
      } catch (error) {
        error.abortRun = true;
        throw error;
      }
    }
    return { ok: false, reason: `emoji item: ${emojiClick}` };
  }

  // Clicking the sticker image is the send action itself. Do not verify by
  // counting message nodes: the chat list is virtualised and lags behind.
  return { ok: true, via };
}

module.exports = {
  JS_SCAN_RESULT,
  CFG,
  S,
  AS_SCRIPT,
  OLD_DAYS,
  PICK_DAYS,
  PICK_SCAN_MS,
  NO_FOCUS_LIMIT,
  NO_FOCUS_REASON,
  FRONT_TAB_AS,
  notify,
  runJs,
  waitFor,
  jsSetSearch,
  ageDays,
  withinPickWindow,
  jsStartScan,
  scanAll,
  ensureReady,
  ensureMessagesReady,
  returnToList,
  jsClickRow,
  jsFirstDue,
  walkDue,
  avatarId,
  normalizeTitle,
  titleMatches,
  waitChatOpen,
  openByRow,
  hasFocus,
  ensureFocus,
  focusTabByUrl,
  openUrlInChrome,
  openChat,
  sendTo,
};

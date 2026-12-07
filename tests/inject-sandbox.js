"use strict";

const assert = require("node:assert/strict");
const vm = require("node:vm");

const { S, ageDays, withinPickWindow, jsStartScan, JS_SCAN_RESULT, jsClickRow, jsFirstDue } = require("../scripts/lib/chrome");

function testPureFunctionsInEmptyContext() {
  const ctx = vm.createContext({});
  vm.runInContext(`${ageDays.toString()}\n${withinPickWindow.toString()}`, ctx);

  assert.equal(vm.runInContext("withinPickWindow(5, 92)", ctx), true);
  assert.equal(vm.runInContext("withinPickWindow(92, 92)", ctx), true);
  assert.equal(vm.runInContext("withinPickWindow(93, 92)", ctx), false);
  assert.equal(vm.runInContext("withinPickWindow(null, 92)", ctx), true);

  assert.throws(
    () => vm.runInContext("withinPickWindow(5)", ctx),
    (err) => err && err.name === "TypeError" && !/PICK_DAYS/.test(err.message)
  );

  const age = vm.runInContext('ageDays("昨天 10:22", new Date(2026, 9, 19, 12, 0))', ctx);
  assert.equal(age, 1);
}

function makeFakeRow({ name, time, avatarSrc, streakSrc, top, parentElement }) {
  const streakImg = streakSrc
    ? {
        src: streakSrc,
        matches(sel) {
          return sel === S.streakIcon;
        },
      }
    : null;
  const avatarImg = avatarSrc
    ? {
        src: avatarSrc,
        matches() {
          return false;
        },
      }
    : null;
  const imgs = [streakImg, avatarImg].filter(Boolean);
  const titleNode = { textContent: name };
  const timeNode = { textContent: time };

  return {
    parentElement,
    innerText: `${name}\n[续火花]`,
    getBoundingClientRect() {
      return { top };
    },
    querySelector(sel) {
      if (sel === S.streakIcon) return streakImg;
      if (sel === S.nameText) return titleNode;
      if (sel === S.timeStr) return timeNode;
      return null;
    },
    querySelectorAll(sel) {
      return sel === "img" ? imgs : [];
    },
  };
}

async function testConcurrentScanLease() {
  const scroller = {
    scrollHeight: 1200,
    clientHeight: 600,
    scrollTop: 0,
    parentElement: null,
    getBoundingClientRect() {
      return { top: 0 };
    },
  };
  let rows = [
    makeFakeRow({
      name: "Alice",
      time: "刚刚",
      avatarSrc: "https://img/alice.png",
      streakSrc: "https://img/gray_normal.png",
      top: 100,
      parentElement: scroller,
    }),
  ];

  const document = {
    body: {},
    querySelector(sel) {
      return sel === S.conversationItem ? rows[0] || null : null;
    },
    querySelectorAll(sel) {
      return sel === S.conversationItem ? rows : [];
    },
  };
  scroller.parentElement = document.body;

  const timers = [];
  const ctx = vm.createContext({
    document,
    window: {},
    Date,
    Math,
    Object,
    Array,
    String,
    Promise,
    setTimeout(fn) {
      timers.push(fn);
      return timers.length;
    },
  });

  const flushMicrotasks = () => new Promise((r) => setImmediate(r));

  // Start scan #1
  assert.equal(vm.runInContext(jsStartScan(true), ctx), "STARTED");
  assert.equal(ctx.window.__huohuaScanId, 1);
  const scan1 = ctx.window.__huohuaScan;
  assert.equal(scan1.done, false);

  // Advance scan #1 through settle()'s initial sleep(700) into sleep(350), then interrupt with scan #2.
  timers.shift()();
  await flushMicrotasks();
  assert.equal(timers.length, 1);

  rows = [
    makeFakeRow({
      name: "Bob",
      time: "刚刚",
      avatarSrc: "https://img/bob.png",
      streakSrc: "https://img/normal_normal.png",
      top: 100,
      parentElement: scroller,
    }),
    // Numeric names would jump ahead of "Bob" if the result kept plain-object key order.
    makeFakeRow({ name: "4422", time: "刚刚", avatarSrc: "https://img/a.png", top: 170, parentElement: scroller }),
    makeFakeRow({ name: "2430", time: "刚刚", avatarSrc: "https://img/b.png", top: 240, parentElement: scroller }),
  ];
  assert.equal(vm.runInContext(jsStartScan(true), ctx), "STARTED");
  assert.equal(ctx.window.__huohuaScanId, 2);
  const scan2 = ctx.window.__huohuaScan;

  // Flush the pending timer belonging to stale scan #1; it must abort immediately without adding more timers or touching scan2.
  const staleTimer = timers.shift();
  staleTimer();
  await flushMicrotasks();
  assert.equal(scan1.done, false);
  assert.deepEqual(Object.keys(scan1.items), []);
  assert.deepEqual(Object.keys(scan2.items), []);

  // Run scan #2's timers to completion.
  for (let steps = 0; steps < 30 && timers.length > 0; steps++) {
    const fn = timers.shift();
    fn();
    await flushMicrotasks();
  }

  assert.equal(scan2.done, true);
  assert.equal(scan2.partial, false);
  assert.deepEqual(Object.keys(scan2.items).sort(), ["2430", "4422", "Bob"]);
  const result = JSON.parse(vm.runInContext(JS_SCAN_RESULT, ctx));
  assert.deepEqual(result.items.map((item) => item.name), ["Bob", "4422", "2430"]);
  assert.equal(scan2.items.Bob.avatarSrc, "https://img/bob.png");
  assert.equal(scan2.items.Bob.iconSrc, "https://img/normal_normal.png");
  // Stale scan #1 must never have written Alice into scan #2 or marked scan1 done.
  assert.equal(scan2.items.Alice, undefined);
  assert.equal(scan1.done, false);
}

async function testWhitespaceAmbiguousScan() {
  let scrollTop = 0;
  const scroller = {
    scrollHeight: 1200,
    clientHeight: 600,
    get scrollTop() {
      return scrollTop;
    },
    set scrollTop(v) {
      scrollTop = Math.min(Math.max(0, v), this.scrollHeight - this.clientHeight);
    },
    parentElement: null,
    getBoundingClientRect() {
      return { top: 0 };
    },
  };
  const makeScrolledRow = (opts) => {
    const row = makeFakeRow(opts);
    row.getBoundingClientRect = () => ({ top: opts.top - scroller.scrollTop });
    return row;
  };
  const rows = [
    makeScrolledRow({ name: "a b", time: "刚刚", avatarSrc: "https://img/1.png", top: 100, parentElement: scroller }),
    makeScrolledRow({ name: "a\u00a0b", time: "刚刚", avatarSrc: "https://img/2.png", top: 170, parentElement: scroller }),
    makeScrolledRow({ name: "c\u00a0d", time: "刚刚", avatarSrc: "https://img/3.png", top: 240, parentElement: scroller }),
  ];
  const document = {
    body: {},
    querySelector(sel) {
      return sel === S.conversationItem ? rows[0] || null : null;
    },
    querySelectorAll(sel) {
      return sel === S.conversationItem ? rows : [];
    },
  };
  scroller.parentElement = document.body;

  const timers = [];
  const ctx = vm.createContext({
    document,
    window: {},
    Date,
    Math,
    Object,
    Array,
    String,
    Promise,
    setTimeout(fn) {
      timers.push(fn);
      return timers.length;
    },
  });
  const flushMicrotasks = () => new Promise((r) => setImmediate(r));

  assert.equal(vm.runInContext(jsStartScan(true), ctx), "STARTED");
  for (let steps = 0; steps < 30 && timers.length > 0; steps++) {
    const fn = timers.shift();
    fn();
    await flushMicrotasks();
  }

  assert.equal(ctx.window.__huohuaScan.done, true);
  const result = JSON.parse(vm.runInContext(JS_SCAN_RESULT, ctx));
  assert.deepEqual(result.ambiguous.slice().sort(), ["a b", "a\u00a0b"]);
  assert.equal(result.ambiguous.includes("c\u00a0d"), false);
  assert.deepEqual(result.items.map((item) => item.name), ["a b", "a\u00a0b", "c\u00a0d"]);
}

// Douyin serves one avatar from several CDN hosts; the row click must match by image key.
function testClickRowAvatarAcrossCdnHosts() {
  const av = (host, key) =>
    `https://${host}.douyinpic.com/img/aweme-avatar/${key}~c5_168x168.webp?biz_tag=aweme_im&s=im_1&sc=avatar`;
  const run = (savedSrc, pageSrc) => {
    let clicks = 0;
    const row = makeFakeRow({ name: "2430", time: "刚刚", avatarSrc: pageSrc, top: 0, parentElement: null });
    row.scrollIntoView = () => {};
    row.dispatchEvent = (ev) => { if (ev.type === "click") clicks++; };
    const ctx = vm.createContext({
      window: {},
      String,
      MouseEvent: class { constructor(type) { this.type = type; } },
      document: { querySelectorAll: (sel) => (sel === S.conversationItem ? [row] : []) },
    });
    return [vm.runInContext(jsClickRow({ name: "2430", avatarSrc: savedSrc }), ctx), clicks];
  };
  const key = "tos-cn-avt-0015_957323d478bb5d78a9a64e042b4946ab";
  assert.deepEqual(run(av("p11", key), av("p3", key)), ["CLICKED", 1]);
  const [other, otherClicks] = run(av("p11", key), av("p11", "tos-cn-avt-0015_66dc168d96e3e6a4b81c45fa7e018349"));
  assert.ok(other.startsWith("AVATAR_MISMATCH "), other);
  assert.equal(otherClicks, 0);
}

// The fast-path walk picks the first due row in screen order and stops once a page is all old.
function testFirstDueRow() {
  const run = (rows, names) => JSON.parse(vm.runInContext(jsFirstDue(names), vm.createContext({
    Date, String,
    document: { querySelectorAll: (sel) => (sel === S.conversationItem ? rows : []) },
  })));
  const row = (name, time) => makeFakeRow({ name, time, top: 0, parentElement: null });
  const screen = [row("Other", "刚刚"), row("Gamma", "刚刚"), row("Alpha", "昨天")];
  assert.deepEqual(run(screen, ["Alpha", "Gamma"]), { due: "Gamma" });
  const recycled = [
    makeFakeRow({ name: "Alpha", time: "刚刚", top: 300, parentElement: null }),
    makeFakeRow({ name: "Gamma", time: "刚刚", top: 100, parentElement: null }),
  ];
  assert.deepEqual(run(recycled, ["Alpha", "Gamma"]), { due: "Gamma" }, "screen position, not DOM order");
  assert.deepEqual(run(screen, ["Beta"]), {});
  assert.deepEqual(run([row("Old1", "2025/03/01"), row("Old2", "2024/12/31")], ["Beta"]), { old: true });
  assert.deepEqual(run([row("Old1", "2025/03/01"), row("Odd", "???")], ["Beta"]), {}, "an unreadable label counts as recent");
}

(async () => {
  testPureFunctionsInEmptyContext();
  testFirstDueRow();
  testClickRowAvatarAcrossCdnHosts();
  await testConcurrentScanLease();
  await testWhitespaceAmbiguousScan();
  console.log("passed: empty-vm isolation, !matches(streakIcon) avatar lookup, and concurrent scanId lease cancellation, list-order scan result");
})();

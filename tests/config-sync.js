"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { ROOT, REQUIRED_CONFIG_KEYS, REQUIRED_SELECTOR_KEYS, loadConfig } = require("../scripts/lib/state");

const cfg = loadConfig();
const scriptsDir = path.join(ROOT, "scripts");
const sourceFiles = [
  path.join(scriptsDir, "huohua.js"),
  path.join(scriptsDir, "lib/state.js"),
  path.join(scriptsDir, "lib/chrome.js"),
];
const combinedSource = sourceFiles.map((f) => fs.readFileSync(f, "utf8")).join("\n");

// 1. Every S.<key> referenced in scripts/ must exist in config.json selectors.
const usedSelectorKeys = new Set();
for (const match of combinedSource.matchAll(/\bS\.([A-Za-z0-9_]+)\b/g)) {
  usedSelectorKeys.add(match[1]);
}
const declaredSelectorKeys = new Set(Object.keys(cfg.selectors));

for (const key of usedSelectorKeys) {
  assert.ok(declaredSelectorKeys.has(key), `Undeclared selector S.${key} referenced in scripts/`);
}

// 2. Every selector key in config.json must be referenced in scripts/ (no dead keys).
for (const key of declaredSelectorKeys) {
  assert.ok(usedSelectorKeys.has(key), `Unused selector key "${key}" in config.json`);
}

// 3. Validator key lists must stay in 1:1 sync with config.json.
assert.deepEqual([...REQUIRED_SELECTOR_KEYS].sort(), [...declaredSelectorKeys].sort());
const topKeys = Object.keys(cfg).filter((k) => k !== "selectors");
assert.deepEqual([...REQUIRED_CONFIG_KEYS].sort(), topKeys.sort());

// 4. Known hardcoded selectors/placeholders must stay centralized in config.json.
const forbiddenHardcodes = [
  "placeholder==='搜索'",
  'placeholder==="搜索"',
  "img:not(.commonStreakicon)",
  "StackLayoutStackTitleBarbackBtn",
  "searchSearchInputsearch_cancel",
  ".emojiEmojiItemimgBox",
];
for (const snippet of forbiddenHardcodes) {
  assert.equal(combinedSource.includes(snippet), false, `Found forbidden hardcoded selector/placeholder: ${snippet}`);
}

console.log(`passed: config.json sync (${declaredSelectorKeys.size} selectors, ${topKeys.length} top-level keys, 0 dead keys, 0 hardcodes)`);

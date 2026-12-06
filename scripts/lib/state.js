"use strict";

const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const CONFIG_FILE = path.join(ROOT, "config.json");
// State lives outside the package so it survives npm/brew upgrades and read-only installs.
const STATE_DIR = path.resolve(process.env.HUOHUA_HOME || path.join(os.homedir(), ".douyin-huohua"));
const LEGACY_STATE_DIR = path.join(ROOT, "state");
const STATE_FILE = path.join(STATE_DIR, "last-run.json");
const LOG_FILE = path.join(STATE_DIR, "huohua.log");
const LIST_FILE = path.join(STATE_DIR, "list.json");

const REQUIRED_CONFIG_KEYS = ["url", "urlNeedle", "emojiName", "grayToken", "reigniteToken"];
const REQUIRED_SELECTOR_KEYS = [
  "conversationItem",
  "nameText",
  "streakIcon",
  "timeStr",
  "searchInput",
  "searchCancelButton",
  "chatBackButton",
  "editor",
  "emojiButton",
  "emojiPanel",
  "emojiItemDesc",
  "emojiItem",
  "emojiItemImage",
];

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function validateConfig(cfg, configPath = CONFIG_FILE) {
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) {
    throw new Error(`Invalid config in ${configPath}: expected a JSON object`);
  }
  for (const key of REQUIRED_CONFIG_KEYS) {
    if (!isNonEmptyString(cfg[key])) {
      throw new Error(`Invalid config in ${configPath}: missing or empty "${key}"`);
    }
  }
  if (!cfg.selectors || typeof cfg.selectors !== "object" || Array.isArray(cfg.selectors)) {
    throw new Error(`Invalid config in ${configPath}: missing "selectors" object`);
  }
  for (const key of REQUIRED_SELECTOR_KEYS) {
    if (!isNonEmptyString(cfg.selectors[key])) {
      throw new Error(`Invalid config in ${configPath}: missing or empty "selectors.${key}"`);
    }
  }
  return cfg;
}

function loadConfig(configPath = CONFIG_FILE) {
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(configPath, "utf8"));
  } catch (error) {
    throw new Error(`Failed to load config from ${configPath}: ${error.message}`);
  }
  return validateConfig(cfg, configPath);
}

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

function log(line) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${line}\n`);
  } catch (_) {
    // Logging is best-effort; the sandboxed session cannot write here.
  }
}

function keyOf(item) {
  return `${item.name}|${item.avatarSrc}`;
}

function sentNames(state) {
  // Keys are "name|avatar"; names may contain "|" themselves, so split at the last one.
  return new Set(Object.keys(state.sent).map((k) => k.slice(0, k.lastIndexOf("|")).trim()));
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

function isScheduledTimeDue(now = new Date()) {
  let exactTime;
  try {
    exactTime = fs.readFileSync(path.join(STATE_DIR, "schedule-time"), "utf8").trim();
  } catch (error) {
    if (error.code === "ENOENT") return true;
    throw error;
  }
  if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(exactTime)) {
    throw new Error("Invalid Beijing scheduled time");
  }
  const beijingTime = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(now);
  return beijingTime >= exactTime;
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
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(state?.date) ||
    !state.sent ||
    typeof state.sent !== "object" ||
    Array.isArray(state.sent) ||
    (state.pending !== undefined && (!Array.isArray(state.pending) || state.pending.some((n) => typeof n !== "string")))
  ) {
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
  state.pending = state.pending.filter((n) => n !== name);
  if (!state.pending.length) delete state.pending;
}

// Once-per-Beijing-day slot: claimed only at the first possible sticker click
// (or when a scan confirms nothing needs sending), so earlier failures retry.
function takeScheduledSlot(state) {
  if (state.done) return false;
  state.done = true;
  return true;
}

function releaseScheduledSlot(state) {
  delete state.done;
}

function parseList(list) {
  if (!Array.isArray(list?.names) || list.names.some((name) => typeof name !== "string" || !name.trim())) return null;
  const names = new Set(list.names);
  const identities = list.identities && !Array.isArray(list.identities) && typeof list.identities === "object"
    ? new Map([...names].map((name) => {
        const avatar = Object.hasOwn(list.identities, name) ? list.identities[name] : null;
        return [name, isNonEmptyString(avatar) ? avatar : null];
      }))
    : undefined;
  return { names, scheduled: list.scheduled === true, identities };
}

function loadList() {
  try {
    return parseList(JSON.parse(fs.readFileSync(LIST_FILE, "utf8")));
  } catch (error) {
    return error.code === "ENOENT" ? undefined : null;
  }
}

function saveList(names, scheduled, identities) {
  writeJson(LIST_FILE, {
    updated: new Date().toISOString(),
    names: [...names],
    scheduled,
    identities: identities && Object.fromEntries(identities),
  });
}

module.exports = {
  ROOT,
  CONFIG_FILE,
  STATE_DIR,
  LEGACY_STATE_DIR,
  STATE_FILE,
  LOG_FILE,
  LIST_FILE,
  REQUIRED_CONFIG_KEYS,
  REQUIRED_SELECTOR_KEYS,
  validateConfig,
  loadConfig,
  migrateLegacyState,
  withRunLock,
  log,
  keyOf,
  sentNames,
  dayKey,
  today,
  readState,
  loadState,
  writeJson,
  saveState,
  clearPending,
  takeScheduledSlot,
  releaseScheduledSlot,
  isScheduledTimeDue,
  parseList,
  loadList,
  saveList,
};

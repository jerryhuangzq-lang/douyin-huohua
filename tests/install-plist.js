"use strict";

const assert = require("node:assert/strict");
const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("os");
const path = require("path");

const { FRONT_TAB_AS } = require("../scripts/lib/chrome");

const ROOT = path.resolve(__dirname, "..");
const INSTALL_SH = path.join(ROOT, "scripts/install.sh");
const PICK_CMD = path.join(ROOT, "scripts/pick.command");
const RUN_CMD = path.join(ROOT, "scripts/run.command");
const APPLESCRIPT = path.join(ROOT, "scripts/chrome-js.applescript");

function runOrThrow(cmd, args, opts = {}) {
  const res = cp.spawnSync(cmd, args, { encoding: "utf8", ...opts });
  if (res.error) throw res.error;
  assert.equal(res.status, 0, `${cmd} ${args.join(" ")} failed (${res.status}):\n${res.stdout}\n${res.stderr}`);
  return res;
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "huohua-plist-"));
try {
  // 1. Static shell & AppleScript syntax checks.
  runOrThrow("bash", ["-n", INSTALL_SH]);
  runOrThrow("zsh", ["-n", PICK_CMD, RUN_CMD]);

  const scpt1 = path.join(tmp, "chrome-js.scpt");
  runOrThrow("osacompile", ["-o", scpt1, APPLESCRIPT]);

  const frontSrc = path.join(tmp, "front-tab.applescript");
  const scpt2 = path.join(tmp, "front-tab.scpt");
  fs.writeFileSync(frontSrc, FRONT_TAB_AS);
  runOrThrow("osacompile", ["-o", scpt2, frontSrc]);

  // 2. Test install.sh --print-plist with spaces and XML special chars (&, <, >, ", ').
  const specialRepo = path.join(tmp, "A & B", "douyin 'huohua' \"test\"");
  const specialScripts = path.join(specialRepo, "scripts");
  const fakeHome = path.join(tmp, "fake home");
  const specialHuohuaHome = path.join(tmp, "state & <logs>");
  const label = "com.test.huohua&1";

  fs.mkdirSync(specialScripts, { recursive: true });
  fs.mkdirSync(fakeHome, { recursive: true });
  fs.copyFileSync(INSTALL_SH, path.join(specialScripts, "install.sh"));

  const printed = runOrThrow("bash", [path.join(specialScripts, "install.sh"), "--print-plist"], {
    env: {
      ...process.env,
      HOME: fakeHome,
      HUOHUA_HOME: specialHuohuaHome,
      HUOHUA_LABEL: label,
    },
  });

  // --print-plist must have zero filesystem side effects.
  assert.equal(fs.existsSync(path.join(fakeHome, "Library")), false);
  assert.equal(fs.existsSync(specialHuohuaHome), false);

  const plistFile = path.join(tmp, "generated.plist");
  fs.writeFileSync(plistFile, printed.stdout);
  runOrThrow("plutil", ["-lint", plistFile]);

  const parsed = JSON.parse(runOrThrow("plutil", ["-convert", "json", "-o", "-", plistFile]).stdout);
  assert.equal(parsed.Label, label);
  assert.equal(parsed.WorkingDirectory, specialRepo);
  assert.equal(parsed.EnvironmentVariables.HUOHUA_HOME, specialHuohuaHome);
  assert.equal(parsed.StandardOutPath, path.join(specialHuohuaHome, "launchd.out.log"));
  assert.equal(parsed.StandardErrorPath, path.join(specialHuohuaHome, "launchd.err.log"));
  assert.equal(parsed.ProgramArguments[1], path.join(specialScripts, "huohua.js"));

  console.log("passed: shell syntax, AppleScript compilation, --print-plist zero-side-effect, XML escaping, and plutil -lint");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

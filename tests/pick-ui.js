"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const cp = require("node:child_process");

// The CLI runs in a child process with this file preloaded. Only lockf is real.
if (require.main !== module) {
  const exec = cp.execFileSync;
  const dir = process.env.HUOHUA_HOME;
  cp.execFileSync = (cmd, args, options) => {
    if (cmd === "/usr/bin/lockf") return exec(cmd, args, options);
    if (cmd === "/usr/bin/open") {
      if (args[0] !== "-a" || args[1] !== "Google Chrome" || !/^http:\/\/127\.0\.0\.1:\d+$/.test(args[2] || "")) {
        throw new Error("Unexpected open args: " + JSON.stringify(args));
      }
      fs.writeFileSync(path.join(dir, "picker-url"), args[2]);
      return "";
    }
    if (cmd !== "osascript") throw new Error("Unexpected external command: " + cmd);
    if (args[0] === "-e") return "OK";
    const js = args[2];
    if (js.includes("location.href")) return "https://www.douyin.com/chat";
    if (js.includes("return 'STARTED'")) {
      fs.appendFileSync(path.join(dir, "scans"), "scan\n");
      return "STARTED";
    }
    if (js === require("../scripts/lib/chrome").JS_SCAN_RESULT) {
      return process.env.PICK_SCAN_RESULT || JSON.stringify({ items: [], partial: false, ambiguous: [] });
    }
    if (js.includes("document.hasFocus()")) return "Y";
    if (js.includes("?'YES':'NO'")) return "YES";
    if (js.includes("NO_SEARCH")) return "UNCHANGED";
    return "OK";
  };
} else {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function httpRequest(baseUrl, method, reqPath, { headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
      const target = new URL(reqPath, baseUrl);
      const req = http.request(
        target,
        { method, headers: { Connection: "close", ...headers }, timeout: 5000 },
        (res) => {
          const chunks = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let json;
            if ((res.headers["content-type"] || "").includes("application/json")) {
              json = JSON.parse(text);
            }
            resolve({ status: res.statusCode, text, json });
          });
        }
      );
      req.on("timeout", () => req.destroy(new Error(`HTTP timeout: ${method} ${reqPath}`)));
      req.on("error", reject);
      if (body !== undefined) req.write(typeof body === "string" ? body : JSON.stringify(body));
      req.end();
    });
  }

  function waitForExit(child, timeoutMs = 5000) {
    if (child.exitCode !== null || child.signalCode !== null) {
      return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for child process exit")), timeoutMs);
      child.once("close", (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal });
      });
    });
  }

  async function withPickerSession(home, script, env, work) {
    let stdout = "";
    let stderr = "";
    const child = cp.spawn(process.execPath, ["-r", __filename, script, "--pick-ui"], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, HUOHUA_HOME: home, ...env },
    });
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });

    try {
      const urlFile = path.join(home, "picker-url");
      const deadline = Date.now() + 5000;
      let url = "";
      while (Date.now() < deadline) {
        if (child.exitCode !== null || child.signalCode !== null) {
          throw new Error(`--pick-ui exited early (${child.exitCode}/${child.signalCode})\n${stdout}\n${stderr}`);
        }
        try {
          const content = fs.readFileSync(urlFile, "utf8").trim();
          if (content) {
            url = content;
            break;
          }
        } catch (err) {
          if (err.code !== "ENOENT") throw err;
        }
        await sleep(20);
      }
      assert.ok(url, `picker-url not written within timeout\n${stdout}\n${stderr}`);

      const page = await httpRequest(url, "GET", "/");
      assert.equal(page.status, 200);
      const tokenMatch = page.text.match(/const token = "([0-9a-f]+)";/);
      assert.ok(tokenMatch, "missing picker token in HTML");

      await work({ url, token: tokenMatch[1], child, output: () => ({ stdout, stderr }) });
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
      await waitForExit(child);
    }
  }

  async function runTests() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "huohua-pick-ui-test-"));
    const app = path.join(dir, "app");
    const script = path.join(app, "scripts/huohua.js");
    fs.cpSync(path.resolve(__dirname, "../scripts"), path.join(app, "scripts"), { recursive: true });
    fs.copyFileSync(path.resolve(__dirname, "../config.json"), path.join(app, "config.json"));

    try {
      // 1 & 2. Cached load + cached uncheck save (strips unchecked identity, 0 Chrome scans)
      const home1 = path.join(dir, "case1");
      fs.mkdirSync(home1);
      const list1 = path.join(home1, "list.json");
      const scans1 = path.join(home1, "scans");
      fs.writeFileSync(list1, JSON.stringify({
        names: ["Alice", "RemovedFriend"],
        scheduled: true,
        identities: {
          Alice: "https://example.invalid/a.png",
          RemovedFriend: "https://example.invalid/r.png",
        },
      }));

      await withPickerSession(home1, script, {}, async ({ url, token, child }) => {
        const headers = { "X-Picker-Token": token };
        const cached = await httpRequest(url, "GET", "/scan", { headers });
        assert.equal(cached.status, 200);
        assert.equal(cached.json.cached, true);
        assert.equal(cached.json.scheduled, true);
        assert.deepEqual(cached.json.rows, [
          { name: "Alice", flame: "已保存", checked: true },
          { name: "RemovedFriend", flame: "已保存", checked: true },
        ]);
        assert.equal(fs.existsSync(scans1), false);

        const savedRes = await httpRequest(url, "POST", "/save", {
          headers: { ...headers, "Content-Type": "application/json" },
          body: { names: ["Alice"], scheduled: true },
        });
        assert.equal(savedRes.status, 200);
        assert.deepEqual(savedRes.json, { count: 1, fromApp: false });

        const exit = await waitForExit(child);
        assert.equal(exit.code, 0);

        const saved = JSON.parse(fs.readFileSync(list1, "utf8"));
        assert.deepEqual(saved.names, ["Alice"]);
        assert.equal(saved.scheduled, true);
        assert.deepEqual(Object.keys(saved.identities), ["Alice"]);
        assert.equal(saved.identities.Alice, "https://example.invalid/a.png");
        assert.equal(fs.existsSync(scans1), false);
      });

      // 3. Manual refresh: unseen verified preserved, duplicate disabled + rejected on save, identities updated
      const home3 = path.join(dir, "case3");
      fs.mkdirSync(home3);
      const list3 = path.join(home3, "list.json");
      const scans3 = path.join(home3, "scans");
      fs.writeFileSync(list3, JSON.stringify({
        names: ["Alice", "OldVerified", "DupOld"],
        scheduled: true,
        identities: {
          Alice: "https://example.invalid/old-a.png",
          OldVerified: "https://example.invalid/old-v.png",
          DupOld: null,
        },
      }));
      const scanPayload3 = JSON.stringify({
        items: [
          { name: "Alice", avatarSrc: "https://example.invalid/new-a.png", text: "", iconSrc: "" },
          { name: "Bob", avatarSrc: "https://example.invalid/new-b.png", text: "", iconSrc: "" },
        ],
        partial: false,
        ambiguous: ["DupOld"],
      });

      await withPickerSession(home3, script, { PICK_SCAN_RESULT: scanPayload3 }, async ({ url, token, child }) => {
        const headers = { "X-Picker-Token": token };
        const refreshed = await httpRequest(url, "GET", "/scan?refresh=1", { headers });
        assert.equal(refreshed.status, 200);
        assert.equal(fs.readFileSync(scans3, "utf8"), "scan\n");

        const byName = new Map(refreshed.json.rows.map((row) => [row.name, row]));
        assert.deepEqual(byName.get("OldVerified"), {
          name: "OldVerified",
          flame: "本次未扫到",
          checked: true,
        });
        assert.equal(byName.get("DupOld").disabled, true);
        assert.equal(byName.get("DupOld").checked, false);

        const rejected = await httpRequest(url, "POST", "/save", {
          headers: { ...headers, "Content-Type": "application/json" },
          body: { names: ["Alice", "DupOld"], scheduled: false },
        });
        assert.equal(rejected.status, 400);

        const savedRes = await httpRequest(url, "POST", "/save", {
          headers: { ...headers, "Content-Type": "application/json" },
          body: { names: ["Alice", "Bob", "OldVerified"], scheduled: false },
        });
        assert.equal(savedRes.status, 200);
        assert.deepEqual(savedRes.json, { count: 3, fromApp: false });

        const exit = await waitForExit(child);
        assert.equal(exit.code, 0);

        const saved = JSON.parse(fs.readFileSync(list3, "utf8"));
        assert.deepEqual(saved.names, ["Alice", "Bob", "OldVerified"]);
        assert.equal(saved.scheduled, false);
        assert.deepEqual(saved.identities, {
          Alice: "https://example.invalid/new-a.png",
          Bob: "https://example.invalid/new-b.png",
          OldVerified: "https://example.invalid/old-v.png",
        });
      });

      // 4. Empty saved list: cached load returns empty without scanning, then refresh=1 scans once
      const home4 = path.join(dir, "case4");
      fs.mkdirSync(home4);
      const list4 = path.join(home4, "list.json");
      const scans4 = path.join(home4, "scans");
      fs.writeFileSync(list4, JSON.stringify({ names: [], scheduled: false }));
      const scanPayload4 = JSON.stringify({
        items: [
          { name: "Charlie", avatarSrc: "https://example.invalid/c.png", text: "", iconSrc: "" },
        ],
        partial: false,
        ambiguous: [],
      });

      await withPickerSession(home4, script, { PICK_SCAN_RESULT: scanPayload4 }, async ({ url, token }) => {
        const headers = { "X-Picker-Token": token };
        const cached = await httpRequest(url, "GET", "/scan", { headers });
        assert.equal(cached.status, 200);
        assert.equal(cached.json.cached, true);
        assert.deepEqual(cached.json.rows, []);
        assert.equal(fs.existsSync(scans4), false);

        const refreshed = await httpRequest(url, "GET", "/scan?refresh=1", { headers });
        assert.equal(refreshed.status, 200);
        assert.equal(fs.readFileSync(scans4, "utf8"), "scan\n");
        assert.deepEqual(refreshed.json.rows.map((row) => row.name), ["Charlie"]);
      });

      console.log("passed: --pick-ui cached load, cached uncheck save, manual refresh (unseen/duplicate/identities), empty saved list");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  runTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

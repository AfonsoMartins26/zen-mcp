/**
 * Installs, checks and removes Zen MCP.
 *
 *   install            copy the program to ~/.zen-mcp and register the native host
 *     --prefs          also allow unsigned and privileged extensions in the default Zen profile
 *     --claude         also add the server to Claude Code (user scope)
 *     --lite           use the extension without privileged code
 *   open               open the extension in Zen, which asks for confirmation
 *   doctor             say what is and is not working
 *   uninstall          undo everything that install did
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const home = os.homedir();
const base = process.env.ZEN_MCP_HOME || path.join(home, ".zen-mcp");
const app = path.join(base, "app");
const EXTENSION = "zen-mcp@zen-mcp.local";
const PREFS = ["xpinstall.signatures.required", "extensions.experiments.enabled"];
const PREF_VALUES = { [PREFS[0]]: false, [PREFS[1]]: true };
const SERVER = "zen-browser";
const BEGIN = "// zen-mcp begin";
const END = "// zen-mcp end";

const [command = "help", ...rest] = process.argv.slice(2);
const has = flag => rest.includes(flag);

const places = {
  darwin: {
    hosts: path.join(home, "Library/Application Support/Mozilla/NativeMessagingHosts"),
    profiles: [path.join(home, "Library/Application Support/zen")],
  },
  linux: {
    hosts: path.join(home, ".mozilla/native-messaging-hosts"),
    profiles: [path.join(home, ".zen"), path.join(home, ".config/zen"), path.join(home, ".var/app/app.zen_browser.zen/.zen")],
  },
}[process.platform];

const manifestPath = places && path.join(places.hosts, "zen_mcp.json");

const PYTHON_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];

/** A Python that will still be there tomorrow: not one of a virtual environment or a version manager's shim. */
function findPython() {
  const dirs = (process.env.PATH || "").split(path.delimiter).filter(d => path.isAbsolute(d) && !/\/shims\/?$|\/T\/|\/tmp\//.test(d));
  for (const file of new Set([...dirs, ...PYTHON_DIRS].map(d => path.join(d, "python3")))) {
    try {
      const [version, fits] = execFileSync(
        file, ["-c", "import sys; print('%d.%d' % sys.version_info[:2], sys.version_info >= (3, 9) and sys.prefix == sys.base_prefix)"],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10000 }
      ).trim().split(" ");
      if (fits === "True") {
        return { file, version };
      }
    } catch {}
  }
  return null;
}

const quote = s => `'${s.replaceAll("'", `'\\''`)}'`;

function wrapper(python, name, script) {
  // Zen and desktop apps start programs with a bare PATH, so spell out Python.
  const pythons = [...new Set([python, ...PYTHON_DIRS.map(d => path.join(d, "python3"))])];
  const file = path.join(base, name);
  fs.writeFileSync(
    file,
    `#!/bin/sh\nexport ZEN_MCP_HOME=${quote(base)}\nfor p in ${pythons.map(quote).join(" ")}; do\n  [ -x "$p" ] && exec "$p" -E -s ${quote(path.join(app, script))}\ndone\necho "zen-mcp: python3 not found" >&2\nexit 1\n`,
    { mode: 0o755 }
  );
  return file;
}

/** The profile Zen opens by default. */
function defaultProfile() {
  for (const dir of places.profiles) {
    for (const [file, re] of [["installs.ini", /^Default=(.+)$/m], ["profiles.ini", /^Path=(.+)$/m]]) {
      const found = fs.existsSync(path.join(dir, file)) && re.exec(fs.readFileSync(path.join(dir, file), "utf8"));
      if (found && fs.existsSync(path.resolve(dir, found[1].trim()))) {
        return path.resolve(dir, found[1].trim());
      }
    }
  }
  return null;
}

const withoutBlock = s => s.replace(new RegExp(`\\n?${BEGIN}[\\s\\S]*?${END}\\n?`), "\n").replace(/^\n+/, "");

function writePrefs(profile) {
  const file = path.join(profile, "user.js");
  const old = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  if (old && !fs.existsSync(`${file}.zen-mcp-backup`)) {
    fs.copyFileSync(file, `${file}.zen-mcp-backup`);
  }
  const lines = PREFS.map(p => `user_pref("${p}", ${PREF_VALUES[p]});`).join("\n");
  const rest = withoutBlock(old);
  fs.writeFileSync(file, `${rest}${rest && !rest.endsWith("\n") ? "\n" : ""}${BEGIN}\n${lines}\n${END}\n`);
}

function readPref(profile, name) {
  const file = path.join(profile, "prefs.js");
  const m = fs.existsSync(file) && new RegExp(`user_pref\\("${name.replaceAll(".", "\\.")}", (true|false)\\)`).exec(fs.readFileSync(file, "utf8"));
  return m ? m[1] === "true" : null;
}

/** When the running Zen started, if that was before our preferences were written: it only reads them at startup. */
function staleZen(profile) {
  const user = profile && path.join(profile, "user.js");
  if (!user || !fs.existsSync(user) || !fs.readFileSync(user, "utf8").includes(BEGIN) || PREFS.every(p => readPref(profile, p) === PREF_VALUES[p])) {
    return null;
  }
  let list;
  try {
    list = execFileSync("ps", ["-axo", "lstart=,comm="], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
  } catch {
    return null;
  }
  const written = fs.statSync(user).mtimeMs;
  const starts = [...list.matchAll(/^\s*(\w{3} \w{3} +\d+ [\d:]+ \d{4})\s+(?:.*\/)?zen(?:-bin)?\s*$/gm)].map(m => new Date(m[1]));
  return starts.find(d => d.getTime() < written) ?? null;
}

const quit = process.platform === "darwin" ? "Cmd+Q" : "Ctrl+Q";
const restartFirst = since => `Zen needs a restart: it has been open since ${since.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })} and has not read the new preferences yet.
  Quit it with ${quit} (closing the window is not enough), open it again and run: node ${path.join(app, "scripts/install.mjs")} open`;

/** Our entry in Claude Code, or null. Throws if the name belongs to something else. */
function registered() {
  let text;
  try {
    text = claude("get", SERVER);
  } catch {
    return null;
  }
  if (!text.includes(path.join(base, "server.sh"))) {
    throw new Error(`Claude Code already has another server called "${SERVER}". It was left alone.`);
  }
  return text;
}

function claude(...args) {
  return execFileSync("claude", ["mcp", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function install() {
  if (path.resolve(root) === path.resolve(app)) {
    throw new Error("Run install from the project folder, not from the installed copy");
  }
  const python = findPython();
  if (!python) {
    throw new Error("Zen MCP needs Python 3.9 or later. Install it from python.org or with Homebrew, then try again");
  }
  const xpi = path.join(root, "dist", has("--lite") ? "zen-mcp-lite.xpi" : "zen-mcp.xpi");
  if (!fs.existsSync(xpi)) {
    execFileSync(process.execPath, [path.join(root, "scripts/build.mjs")], { stdio: "inherit" });
  }
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  fs.rmSync(app, { recursive: true, force: true });
  for (const part of ["server", "host", "scripts"]) {
    fs.cpSync(path.join(root, part), path.join(app, part), { recursive: true, filter: f => path.basename(f) !== "__pycache__" });
  }
  fs.copyFileSync(path.join(root, "package.json"), path.join(app, "package.json"));
  fs.copyFileSync(xpi, path.join(base, "zen-mcp.xpi"));
  const host = wrapper(python.file, "host.sh", "host/host.py");
  const server = wrapper(python.file, "server.sh", "server/main.py");
  fs.mkdirSync(places.hosts, { recursive: true });
  fs.writeFileSync(manifestPath, `${JSON.stringify({
    name: "zen_mcp", description: "Zen MCP native host", path: host, type: "stdio", allowed_extensions: [EXTENSION],
  }, null, 2)}\n`);
  console.log(`✓ Program in ${base}`);
  console.log(`✓ Native host registered in ${manifestPath}`);

  if (has("--prefs")) {
    const profile = defaultProfile();
    if (!profile) {
      throw new Error("Could not find the Zen profile");
    }
    writePrefs(profile);
    console.log(`✓ Preferences written to ${path.join(profile, "user.js")} (they apply once Zen restarts)`);
  }
  if (has("--claude")) {
    if (!registered()) {
      claude("add", "--scope", "user", SERVER, "--", server);
    }
    console.log(`✓ Server "${SERVER}" added to Claude Code (all folders)`);
  }
  console.log(`\nStill to do: ${has("--prefs") ? "restart Zen and " : ""}install the extension with\n  node ~/.zen-mcp/app/scripts/install.mjs open`);
}

function openExtension() {
  const since = staleZen(defaultProfile());
  if (since) {
    throw new Error(restartFirst(since));
  }
  const file = path.join(base, "zen-mcp.xpi");
  if (process.platform === "darwin") {
    execFileSync("open", ["-a", "Zen", file]);
  } else {
    execFileSync("xdg-open", [file]);
  }
  console.log("Zen will ask whether to add Zen MCP. Confirm it there.\nIf Zen opens links from other apps in Little Zen, the question shows up in that small window.");
}

function hello(file) {
  return new Promise(resolve => {
    const s = net.connect(file);
    const end = v => {
      s.destroy();
      resolve(v);
    };
    s.setTimeout(2000, () => end(null));
    s.on("error", () => end(null));
    s.on("connect", () => s.write('{"type":"hello"}\n'));
    s.on("data", d => end(JSON.parse(String(d).split("\n")[0])));
  });
}

async function doctor() {
  let bad = 0;
  const check = (ok, good, fix) => {
    bad += ok ? 0 : 1;
    console.log(ok ? `✓ ${good}` : `✗ ${fix}`);
  };
  check(fs.existsSync(path.join(app, "server/main.py")), `Program in ${base}`, "The program is not installed: run install");
  const python = findPython();
  check(python, `Python ${python?.version} in ${python?.file}`, "Python 3.9 or later is missing: install it from python.org or with Homebrew, then run install");
  let manifest = null;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch {}
  check(manifest && fs.existsSync(manifest.path), "Native host registered", "The native host is not registered: run install");
  const profile = defaultProfile();
  const since = staleZen(profile);
  if (since) {
    check(false, "", restartFirst(since));
  } else if (profile) {
    const exts = path.join(profile, "extensions", `${EXTENSION}.xpi`);
    check(fs.existsSync(exts), "Extension installed in the default profile", "The extension is not installed in the default profile: run open");
    for (const p of PREFS) {
      const v = readPref(profile, p);
      check(v === PREF_VALUES[p], `${p} = ${v}`, `${p} should be ${PREF_VALUES[p]}: change it in about:config, or run install --prefs and restart Zen`);
    }
  }
  const run = path.join(base, "run");
  const socks = fs.existsSync(run) ? fs.readdirSync(run).filter(f => f.endsWith(".sock")) : [];
  const live = (await Promise.all(socks.map(f => hello(path.join(run, f))))).filter(Boolean);
  // Not worth a second complaint while the restart is pending.
  (live.length || !since) && check(live.length > 0, `Connected to: ${live.map(i => `${i.name} (extension ${i.version}, ${i.trustedInput ? "trusted input" : "basic mode"})`).join(", ")}`,
    "No Zen connected: open Zen and check in about:addons that the extension is enabled");
  const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const old = live.find(i => i.version !== version);
  if (old) {
    check(false, "", `The extension in Zen is ${old.version} and the program is ${version}: run open and accept the extension in Zen`);
  }
  let known = null;
  try {
    known = registered();
  } catch {}
  check(known, "Server registered in Claude Code", "The server is not in Claude Code: run install --claude");
  process.exitCode = bad ? 1 : 0;
}

function uninstall() {
  try {
    if (registered()) {
      claude("remove", "--scope", "user", SERVER);
      console.log("✓ Removed from Claude Code");
    }
  } catch (e) {
    console.log(`  ${e.message}`);
  }
  fs.rmSync(manifestPath, { force: true });
  const profile = defaultProfile();
  const user = profile && path.join(profile, "user.js");
  if (user && fs.existsSync(user) && fs.readFileSync(user, "utf8").includes(BEGIN)) {
    const left = withoutBlock(fs.readFileSync(user, "utf8"));
    if (left.trim()) {
      fs.writeFileSync(user, left);
    } else {
      fs.rmSync(user);
    }
    console.log("✓ Preferences removed from user.js");
    console.log(`  Zen keeps the last values: reset ${PREFS.join(" and ")} in about:config`);
  }
  fs.rmSync(base, { recursive: true, force: true });
  console.log(`✓ ${base} deleted\n\nStill to do: remove the extension in about:addons.`);
}

const commands = { install, open: openExtension, doctor, uninstall };
if (!places) {
  console.error("Zen MCP works on macOS and Linux");
  process.exit(1);
}
if (!Object.hasOwn(commands, command)) {
  console.log("Usage: node scripts/install.mjs install [--prefs] [--claude] [--lite] | open | doctor | uninstall");
  process.exit(command === "help" ? 0 : 1);
}
try {
  await commands[command]();
} catch (e) {
  console.error(`✗ ${e.stderr || e.message}`);
  process.exit(1);
}

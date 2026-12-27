/** Starts a throwaway Zen (own profile, own home), the extension and an MCP client. */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

export const root = path.resolve(import.meta.dirname, "..");
const ZEN = process.env.ZEN_BIN || "/Applications/Zen.app/Contents/MacOS/zen";
const PYTHON = process.env.PYTHON_BIN || "python3";
export const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function until(fn, what, ms = 20000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) {
        return v;
      }
    } catch (e) {
      last = e;
    }
    await sleep(150);
  }
  throw new Error(`Timed out: ${what}${last ? ` (${last.message})` : ""}`);
}

export class Bidi {
  static async open(url) {
    const b = new Bidi();
    b.ws = new WebSocket(url);
    b.waiting = new Map();
    b.next = 1;
    await new Promise((ok, no) => {
      b.ws.onopen = ok;
      b.ws.onerror = () => no(new Error("bidi refused"));
    });
    b.ws.onmessage = ({ data }) => {
      const m = JSON.parse(data);
      const w = b.waiting.get(m.id);
      b.waiting.delete(m.id);
      if (m.type === "error") {
        w?.no(new Error(`${m.error}: ${m.message}`));
      } else {
        w?.ok(m.result);
      }
    };
    // By default this channel closes dialogs by itself, behind the back of the tools under test.
    await b.send("session.new", { capabilities: { alwaysMatch: { unhandledPromptBehavior: { default: "ignore" } } } });
    return b;
  }
  send(method, params = {}) {
    const id = this.next++;
    return new Promise((ok, no) => {
      this.waiting.set(id, { ok, no });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async contexts() {
    return (await this.send("browsingContext.getTree")).contexts;
  }
  async eval(context, expression) {
    const r = await this.send("script.evaluate", { expression, target: { context }, awaitPromise: true });
    if (r.type === "exception") {
      throw new Error(r.exceptionDetails.text);
    }
    return r.result.value;
  }
}

export class Zen {
  constructor() {
    this.dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "zt-"));
    this.home = path.join(this.dir, "home");
    this.profile = path.join(this.dir, "profile");
    this.mcpHome = path.join(this.dir, "m");
    for (const d of [this.home, this.profile, this.mcpHome]) {
      fs.mkdirSync(d, { recursive: true });
    }
    this.port = 9400 + Math.floor(Math.random() * 500);
  }

  prefs(extra = {}) {
    const all = {
      "xpinstall.signatures.required": false,
      "extensions.experiments.enabled": true,
      "browser.shell.checkDefaultBrowser": false,
      "zen.welcome-screen.seen": true,
      "datareporting.policy.dataSubmissionEnabled": false,
      "app.update.enabled": false,
      // Gecko drops visits when one site gets many in a row, as here.
      "places.history.floodingPrevention.enabled": false,
      "browser.download.dir": path.join(this.dir, "downloads"),
      "browser.download.folderList": 2,
      ...extra,
    };
    fs.writeFileSync(
      path.join(this.profile, "user.js"),
      Object.entries(all).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});\n`).join("")
    );
  }

  nativeHost() {
    const wrapper = path.join(this.mcpHome, "host.sh");
    fs.writeFileSync(
      wrapper,
      `#!/bin/sh\nZEN_MCP_HOME='${this.mcpHome}' exec '${PYTHON}' '${path.join(root, "host/host.py")}'\n`,
      { mode: 0o755 }
    );
    const dir = path.join(this.home, "Library/Application Support/Mozilla/NativeMessagingHosts");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "zen_mcp.json"), JSON.stringify({
      name: "zen_mcp", description: "test", path: wrapper, type: "stdio", allowed_extensions: ["zen-mcp@zen-mcp.local"],
    }));
  }

  async start({ headless = true } = {}) {
    this.log = fs.openSync(path.join(this.dir, "zen.log"), "a");
    this.proc = spawn(
      ZEN,
      [...(headless ? ["--headless"] : []), "--no-remote", "--new-instance", "-profile", this.profile, `--remote-debugging-port=${this.port}`],
      { env: { ...process.env, HOME: this.home, CFFIXED_USER_HOME: this.home, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" }, stdio: ["ignore", this.log, this.log] }
    );
    this.bidi = await until(() => Bidi.open(`ws://127.0.0.1:${this.port}/session`), "Zen to start", 40000);
  }

  install(file) {
    return this.bidi.send("webExtension.install", { extensionData: { type: "archivePath", path: file }, "moz:permanent": true });
  }

  async stop() {
    const gone = new Promise(r => this.proc.once("exit", r));
    this.proc.kill("SIGTERM");
    await Promise.race([gone, sleep(8000)]);
    if (this.proc.exitCode === null) {
      this.proc.kill("SIGKILL");
    }
  }

  clean() {
    try {
      fs.rmSync(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // One of Zen's processes is still writing. The system empties its temporary folder by itself.
    }
  }
}

export class Client {
  constructor(zen, { cwd = root, roots } = {}) {
    this.proc = spawn(PYTHON, [path.join(root, "server/main.py")], {
      cwd, env: { ...process.env, ZEN_MCP_HOME: zen.mcpHome }, stdio: ["pipe", "pipe", "inherit"],
    });
    this.waiting = new Map();
    this.next = 1;
    this.roots = roots;
    let buffer = "";
    this.proc.stdout.on("data", d => {
      buffer += d;
      let i;
      while ((i = buffer.indexOf("\n")) >= 0) {
        const m = JSON.parse(buffer.slice(0, i));
        buffer = buffer.slice(i + 1);
        if (m.method === "roots/list") {
          this.write({ id: m.id, result: { roots: (roots || []).map(p => ({ uri: `file://${p}` })) } });
          continue;
        }
        this.waiting.get(m.id)?.(m);
        this.waiting.delete(m.id);
      }
    });
  }
  write(m) {
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
  }
  request(method, params) {
    const id = this.next++;
    return new Promise(r => {
      this.waiting.set(id, r);
      this.write({ id, method, params });
    });
  }
  async init() {
    const r = await this.request("initialize", {
      protocolVersion: "2025-06-18", capabilities: this.roots ? { roots: {} } : {}, clientInfo: { name: "test" },
    });
    this.write({ method: "notifications/initialized" });
    return r.result;
  }
  async raw(name, args = {}) {
    const { result } = await this.request("tools/call", { name, arguments: args });
    const out = result.content.filter(c => c.type === "text").map(c => c.text).join("\n");
    return { error: !!result.isError, text: out, images: result.content.filter(c => c.type === "image") };
  }
  async call(name, args) {
    const r = await this.raw(name, args);
    if (r.error) {
      throw new Error(`${name}: ${r.text}`);
    }
    return r;
  }
  close() {
    this.proc.stdin.end();
  }
}

export function site(pages) {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const { pathname } = new URL(req.url, "http://x");
      const page = pages[pathname];
      if (!page) {
        res.writeHead(404).end("not found");
        return;
      }
      if (typeof page === "function") {
        page(req, res);
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", ...(page.headers || {}) });
      res.end(`<!doctype html>${page.html ?? page}`);
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

/** Console and network history of one tab. */
import { hostOf, redactUrl } from "./util.js";
import { priv } from "./page.js";

const LIMIT = 1000;

export class Monitor {
  constructor(tabId) {
    this.tabId = tabId;
    this.host = null;
    this.console = [];
    this.requests = new Map();
    this.watchFrame(0);

    const filter = { urls: ["<all_urls>"], tabId };
    const wr = browser.webRequest;
    const on = (event, fn) => {
      event.addListener(fn, filter);
      this.off.push(() => event.removeListener(fn));
    };
    this.off = [];
    on(wr.onBeforeRequest, d => {
      if (d.type === "main_frame") {
        this.navigated(hostOf(d.url));
      }
      this.requests.set(d.requestId, {
        method: d.method, url: d.url, type: d.type, status: "pending", start: d.timeStamp,
      });
      if (this.requests.size > LIMIT) {
        this.requests.delete(this.requests.keys().next().value);
      }
    });
    on(wr.onBeforeRedirect, d => this.finish(d, `${d.statusCode} → ${redactUrl(d.redirectUrl)}`, false));
    on(wr.onCompleted, d => this.finish(d, d.statusCode + (d.fromCache ? " (cache)" : "")));
    on(wr.onErrorOccurred, d => this.finish(d, `failed (${d.error})`));
  }

  finish(d, status, final = true) {
    const r = this.requests.get(d.requestId);
    if (!r) {
      return;
    }
    r.status = status;
    r.ms = Math.round(d.timeStamp - r.start);
    if (!final) {
      // The redirected request reuses the id, so keep this hop under its own key.
      this.requests.delete(d.requestId);
      this.requests.set(`${d.requestId}@${d.timeStamp}`, r);
    }
  }

  navigated(host) {
    if (this.host !== null && host !== this.host) {
      this.console = [];
      this.requests.clear();
    }
    this.host = host;
  }

  async watchFrame(frameId) {
    if (priv.ready) {
      const past = await priv.soft("startConsole", this.tabId, { frameId }, []);
      for (const e of past || []) {
        this.log(e);
      }
      return;
    }
    // Lite build: wrap console in the page. Misses what ran before injection.
    browser.scripting
      .executeScript({
        target: { tabId: this.tabId, frameIds: [frameId] },
        injectImmediately: true,
        world: "MAIN",
        func: () => {
          if (window.__zenMcpConsole) {
            return;
          }
          const buffer = [];
          Object.defineProperty(window, "__zenMcpConsole", { value: buffer });
          const add = (level, args) => {
            const show = a => {
              try {
                return typeof a === "string" ? a : a instanceof Error ? String(a) : JSON.stringify(a) ?? String(a);
              } catch {
                return String(a);
              }
            };
            buffer.push({ level, text: args.map(show).join(" ").slice(0, 2000), source: "", time: Date.now() });
            if (buffer.length > 500) {
              buffer.shift();
            }
          };
          for (const level of ["log", "info", "warn", "error", "debug"]) {
            const original = console[level];
            console[level] = function (...args) {
              add(level === "warn" ? "warning" : level, args);
              return original.apply(this, args);
            };
          }
          addEventListener("error", e => add("exception", [e.message]));
          addEventListener("unhandledrejection", e => add("exception", [`Unhandled rejection: ${e.reason}`]));
        },
      })
      .catch(() => {});
  }

  async pullLite() {
    if (priv.ready) {
      return;
    }
    const res = await browser.scripting
      .executeScript({
        target: { tabId: this.tabId, allFrames: true }, world: "MAIN",
        func: () => window.__zenMcpConsole?.splice(0) ?? [],
      })
      .catch(() => []);
    for (const r of res) {
      for (const e of r.result || []) {
        this.log(e);
      }
    }
  }

  log(entry) {
    this.console.push(entry);
    if (this.console.length > LIMIT) {
      this.console.shift();
    }
  }

  stop() {
    for (const off of this.off) {
      off();
    }
  }
}

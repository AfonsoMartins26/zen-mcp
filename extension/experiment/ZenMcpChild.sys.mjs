/**
 * Runs in the content process, one instance per frame. Dispatches trusted input
 * inside the page's own window, so it works in background tabs and never moves
 * the user's real cursor or focus.
 */
const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  event: "chrome://remote/content/shared/webdriver/Event.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

function importFirst(...urls) {
  let last;
  for (const url of urls) {
    try {
      return ChromeUtils.importESModule(url);
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

ChromeUtils.defineLazyGetter(lazy, "dbg", () => {
  const { addDebuggerToGlobal } = importFirst(
    "moz-src:///devtools/platform/jsdebugger.sys.mjs",
    "resource://gre/modules/jsdebugger.sys.mjs"
  );
  addDebuggerToGlobal(globalThis);
  // eslint-disable-next-line no-undef
  return new Debugger();
});

ChromeUtils.defineLazyGetter(
  lazy,
  "Reflect",
  () =>
    importFirst(
      "moz-src:///toolkit/components/reflect/reflect.sys.mjs",
      "resource://gre/modules/reflect.sys.mjs"
    ).Reflect
);

const FILE_PICKER_TOPIC = "file-input-picker-opening";
const MAX_ARG = 2000;

/** Serialises any page value to text. Evaluated inside the page. */
const SERIALIZER = `(function (value) {
  if (value === undefined) return "undefined";
  if (typeof value === "string") return value;
  if (value === null || typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "bigint") return value + "n";
  if (typeof value === "symbol" || typeof value === "function") return String(value);
  const node = n => {
    if (n.nodeType === 1) {
      const c = n.cloneNode(false).outerHTML;
      return c.length > 300 ? c.slice(0, 300) + "…" : c;
    }
    return "[" + n.nodeName + "]";
  };
  if (value instanceof Node) return node(value);
  if (value instanceof Error) return value.stack ? value + "\\n" + value.stack : String(value);
  const seen = new WeakSet();
  const conv = (v, d) => {
    if (typeof v === "bigint") return v + "n";
    if (typeof v === "function") return "[Function " + (v.name || "anonymous") + "]";
    if (typeof v === "symbol") return String(v);
    if (v === null || typeof v !== "object") return v;
    if (v instanceof Node) return node(v);
    if (v === window || v instanceof Window) return "[Window]";
    if (v instanceof Error) return String(v);
    if (seen.has(v)) return "[Circular]";
    if (d > 8) return "[…]";
    if (typeof v.toJSON === "function") return v.toJSON();
    seen.add(v);
    let out;
    if (v instanceof Map) out = [...v].map(([k, x]) => [conv(k, d + 1), conv(x, d + 1)]);
    else if (Array.isArray(v) || v instanceof Set || v instanceof NodeList || v instanceof HTMLCollection)
      out = [...v].map(x => conv(x, d + 1));
    else {
      out = {};
      for (const k in v) {
        try { out[k] = conv(v[k], d + 1); } catch (e) { out[k] = "[Threw]"; }
      }
    }
    seen.delete(v);
    return out;
  };
  return JSON.stringify(conv(value, 0), null, 2);
})`;

export class ZenMcpChild extends JSWindowActorChild {
  #console = null;
  #pickerInput = null;
  #stopPicker = null;

  didDestroy() {
    this.#stopConsole();
    this.#stopPicker?.();
  }

  async receiveMessage({ name, data }) {
    const handler = this[`do_${name}`];
    if (!handler) {
      throw new Error(`Unknown message ${name}`);
    }
    try {
      return { ok: await handler.call(this, data || {}) };
    } catch (e) {
      return { error: String(e?.message || e) };
    }
  }

  get #win() {
    const win = this.contentWindow;
    if (!win) {
      throw new Error("The page is no longer available");
    }
    return win;
  }

  #dispatch(fn) {
    // Actor messages run with a raised microtask level; lower it so that the
    // page's promise callbacks run between events, as with native input.
    const utils = this.#win.windowUtils;
    const level = utils.microTaskLevel;
    utils.microTaskLevel = 0;
    try {
      return fn();
    } finally {
      try {
        utils.microTaskLevel = level;
      } catch (e) {}
    }
  }

  #deepest(x, y) {
    let el = this.#win.document.elementFromPoint(x, y);
    while (el?.openOrClosedShadowRoot) {
      const inner = el.openOrClosedShadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) {
        break;
      }
      el = inner;
    }
    return el;
  }

  /** If the point is over an iframe, says which one and where inside it. */
  do_hitTest({ x, y }) {
    const el = this.#deepest(x, y);
    const child = el?.browsingContext;
    if (!child || !/^(iframe|frame|object|embed)$/i.test(el.localName)) {
      return { frame: null };
    }
    const r = el.getBoundingClientRect();
    const cs = this.#win.getComputedStyle(el);
    const sx = el.offsetWidth ? r.width / el.offsetWidth : 1;
    const sy = el.offsetHeight ? r.height / el.offsetHeight : 1;
    return {
      frame: child.id,
      x: (x - r.left) / sx - el.clientLeft - parseFloat(cs.paddingLeft || 0),
      y: (y - r.top) / sy - el.clientTop - parseFloat(cs.paddingTop || 0),
    };
  }

  do_focusedFrame() {
    let el = this.#win.document.activeElement;
    while (el?.openOrClosedShadowRoot?.activeElement) {
      el = el.openOrClosedShadowRoot.activeElement;
    }
    return { frame: el?.browsingContext?.id ?? null };
  }

  async do_mouse({ type, x, y, button = 0, buttons, clickCount = 1, mods = {} }) {
    const win = this.#win;
    const ev = { type, button, clickCount, ...mods };
    if (buttons !== undefined) {
      ev.buttons = buttons;
    }
    let suppress;
    if (type === "contextmenu") {
      // Let the page react, but keep the browser's own menu from popping up
      // over whatever the user is doing.
      const target = win.docShell.chromeEventHandler;
      const opts = { capture: true, mozSystemGroup: true };
      suppress = e => {
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      target.addEventListener("contextmenu", suppress, opts);
      try {
        await this.#dispatch(() => lazy.event.synthesizeMouseAtPoint(x, y, ev, win));
      } finally {
        target.removeEventListener("contextmenu", suppress, opts);
      }
      return true;
    }
    await this.#dispatch(() => lazy.event.synthesizeMouseAtPoint(x, y, ev, win));
    return true;
  }

  async do_wheel({ x, y, deltaX, deltaY, mods = {} }) {
    const win = this.#win;
    const handler = win.docShell.chromeEventHandler;
    let prevented = false;
    const watch = e => {
      prevented ||= e.defaultPrevented;
    };
    handler.addEventListener("wheel", watch, { mozSystemGroup: true });
    try {
      const done = this.#dispatch(() =>
        lazy.event.synthesizeWheelAtPoint(x, y, { deltaX, deltaY, deltaMode: 0, ...mods }, win)
      );
      await Promise.race([done, new Promise(r => win.setTimeout(r, 500))]);
      await ChromeUtils.endWheelTransaction?.(win);
    } finally {
      handler.removeEventListener("wheel", watch, { mozSystemGroup: true });
    }
    // A page that cancels the wheel (maps, canvases) scrolled on its own terms.
    return { prevented };
  }

  /** keys: [{key, code, printable, location, mods}] */
  async do_keys({ keys }) {
    for (const k of keys) {
      const win = this.#win;
      const data = { key: k.key, code: k.code || undefined, location: k.location || 0, printable: k.printable, ...k.mods };
      this.#dispatch(() => lazy.event.sendSingleKey(data, win, "keydown"));
      if (this.contentWindow) {
        this.#dispatch(() => lazy.event.sendSingleKey(data, this.contentWindow, "keyup"));
      }
      await new Promise(r => Services.tm.dispatchToMainThread(r));
    }
    return true;
  }

  do_insertText({ text }) {
    this.#dispatch(() => this.#win.windowUtils.sendContentCommandEvent("insertText", null, text));
    return true;
  }

  /** Collapses a selection under the point, so a drag selects instead of moving text. */
  do_clearSelection() {
    this.#win.getSelection()?.removeAllRanges();
    return true;
  }

  /**
   * Source of an async function that returns the value of the code's last
   * expression, REPL style. Null if the code does not parse even inside one.
   */
  #toExpression(code) {
    const parse = src => {
      try {
        return lazy.Reflect.parse(`async function f(){\n${src}\n}`, { loc: false }).body[0].body.body;
      } catch (e) {
        return null;
      }
    };
    const body = parse(code);
    if (!body) {
      return null;
    }
    if (body.at(-1)?.type === "ExpressionStatement") {
      // Find where the last statement starts: the split that leaves all the
      // other statements before it and exactly one expression after it.
      const starts = [0];
      for (const m of code.matchAll(/[;\n}]/g)) {
        starts.push(m.index + 1);
      }
      for (const at of starts.reverse().slice(0, 500)) {
        const head = code.slice(0, at);
        const tail = code.slice(at);
        const last = parse(tail);
        if (last?.length === 1 && last[0].type === "ExpressionStatement" && parse(head)?.length === body.length - 1) {
          const expression = tail.replace(/;\s*$/, "");
          if (parse(`return (${expression}\n)`)) {
            return `(async () => {\n${head}\nreturn (${expression}\n)\n})()`;
          }
        }
      }
    }
    return `(async () => {\n${code}\n})()`;
  }

  async do_evaluate({ code, timeout = 30000 }) {
    const win = this.#win;
    const { dbg } = lazy;
    const global = dbg.makeGlobalObjectReference(win);
    const opts = { bypassCSP: true, url: "zen-mcp-eval" };
    const describe = thrown => {
      let v = thrown;
      if (v && typeof v === "object" && "unsafeDereference" in v) {
        v = v.unsafeDereference();
      }
      try {
        const name = v?.name ? `${v.name}: ` : "";
        return v?.message !== undefined ? `${name}${v.message}` : String(v);
      } catch (e) {
        return "Unknown error";
      }
    };

    let completion = global.executeInGlobal(code, opts);
    if (completion && "throw" in completion) {
      const message = describe(completion.throw);
      const syntax = /^SyntaxError/.test(message);
      const wrapped = syntax ? this.#toExpression(code) : null;
      if (!wrapped) {
        return { error: message };
      }
      completion = global.executeInGlobal(wrapped, opts);
      if (completion && "throw" in completion) {
        return { error: describe(completion.throw) };
      }
    }
    if (!completion) {
      return { error: "Execution was terminated" };
    }

    const { promise, resolve } = Promise.withResolvers();
    const done = Cu.exportFunction((ok, text) => resolve(ok ? { value: text } : { error: text }), win);
    const timer = win.setTimeout(
      () => resolve({ error: `Timed out after ${timeout / 1000}s waiting for the result` }),
      timeout
    );
    const settled = global.executeInGlobalWithBindings(
      `(() => {
        const ser = ${SERIALIZER};
        const err = e => { try { return e && e.message !== undefined ? (e.name || "Error") + ": " + e.message : ser(e); } catch (_) { return "Unknown error"; } };
        const isPromise = __v !== null && (typeof __v === "object" || typeof __v === "function") && typeof __v.then === "function";
        const ok = v => { try { __done(true, ser(v)); } catch (e) { __done(false, err(e)); } };
        if (isPromise) __v.then(ok, e => __done(false, err(e)));
        else ok(__v);
      })()`,
      { __v: completion.return, __done: global.makeDebuggeeValue(done) },
      opts
    );
    if (settled && "throw" in settled) {
      resolve({ error: describe(settled.throw) });
    }
    try {
      return await promise;
    } finally {
      this.contentWindow?.clearTimeout(timer);
      try {
        dbg.removeDebuggee(win);
      } catch (e) {}
    }
  }

  // ── Console ───────────────────────────────────────────────────────────────

  #arg(value) {
    let text;
    try {
      if (typeof value === "string") {
        text = value;
      } else if (value === null || typeof value !== "object") {
        text = String(value);
      } else {
        const raw = Cu.waiveXrays(value);
        text = raw.message !== undefined && raw.stack !== undefined
          ? `${raw.name}: ${raw.message}`
          : JSON.stringify(raw) ?? String(raw);
      }
    } catch (e) {
      text = Object.prototype.toString.call(value);
    }
    return text.length > MAX_ARG ? `${text.slice(0, MAX_ARG)}…` : text;
  }

  #fromApi(ev) {
    return {
      level: ev.level === "warn" ? "warning" : ev.level,
      text: Array.from(ev.arguments || [], a => this.#arg(a)).join(" "),
      source: ev.filename ? `${ev.filename}:${ev.lineNumber}:${ev.columnNumber}` : "",
      time: ev.timeStamp || Date.now(),
    };
  }

  #fromError(msg, innerId) {
    if (!(msg instanceof Ci.nsIScriptError) || msg.innerWindowID !== innerId) {
      return null;
    }
    if (!/content javascript/i.test(msg.category)) {
      return null;
    }
    const warning = !!(msg.flags & Ci.nsIScriptError.warningFlag);
    return {
      level: warning ? "warning" : "exception",
      text: msg.errorMessage,
      source: msg.sourceName ? `${msg.sourceName}:${msg.lineNumber}:${msg.columnNumber}` : "",
      time: msg.timeStamp || Date.now(),
    };
  }

  /** Starts capture and returns what this document has already logged. */
  do_startConsole() {
    if (this.#console) {
      return [];
    }
    const innerId = this.manager.innerWindowId;
    const storage = Cc["@mozilla.org/consoleAPI-storage;1"].getService(Ci.nsIConsoleAPIStorage);
    const past = [];
    for (const ev of storage.getEvents(innerId)) {
      past.push(this.#fromApi(ev));
    }
    for (const msg of Services.console.getMessageArray()) {
      const entry = this.#fromError(msg, innerId);
      if (entry) {
        past.push(entry);
      }
    }
    const push = entry => {
      try {
        this.sendAsyncMessage("console", entry);
      } catch (e) {}
    };
    const apiListener = ev => {
      ev = ev?.wrappedJSObject ?? ev;
      if (ev.innerID === innerId) {
        push(this.#fromApi(ev));
      }
    };
    const errorListener = {
      QueryInterface: ChromeUtils.generateQI(["nsIConsoleListener"]),
      observe: msg => {
        const entry = this.#fromError(msg, innerId);
        if (entry) {
          push(entry);
        }
      },
    };
    storage.addLogEventListener(
      apiListener,
      Cc["@mozilla.org/systemprincipal;1"].createInstance(Ci.nsIPrincipal)
    );
    Services.console.registerListener(errorListener);
    this.#console = { storage, apiListener, errorListener };
    return past.sort((a, b) => a.time - b.time);
  }

  #stopConsole() {
    if (!this.#console) {
      return;
    }
    const { storage, apiListener, errorListener } = this.#console;
    this.#console = null;
    try {
      storage.removeLogEventListener(apiListener);
      Services.console.unregisterListener(errorListener);
    } catch (e) {}
  }

  // ── File inputs ───────────────────────────────────────────────────────────

  /** Remembers the <input type=file> whose picker the page tries to open. */
  do_watchPicker({ ms = 1500 }) {
    this.#stopPicker?.();
    const obs = {
      observe: subject => {
        if ((subject?.documentGlobal ?? subject?.ownerGlobal) === this.contentWindow) {
          this.#pickerInput = Cu.getWeakReference(subject);
          this.sendAsyncMessage("picker", { multiple: subject.multiple });
        }
      },
    };
    Services.obs.addObserver(obs, FILE_PICKER_TOPIC);
    const timer = lazy.setTimeout(() => this.#stopPicker?.(), ms);
    this.#stopPicker = () => {
      this.#stopPicker = null;
      lazy.clearTimeout(timer);
      Services.obs.removeObserver(obs, FILE_PICKER_TOPIC);
    };
    return true;
  }

  do_setPickerFiles({ files }) {
    const input = this.#pickerInput?.get();
    if (!input) {
      return { missing: true };
    }
    if (files.length > 1 && !input.multiple) {
      throw new Error("This file input accepts a single file");
    }
    const win = this.#win;
    const list = files.map(f => {
      const bytes = Uint8Array.from(atob(f.data), c => c.charCodeAt(0));
      return new win.File([Cu.cloneInto(bytes, win)], f.name, { type: f.mimeType || "" });
    });
    input.mozSetFileArray(list);
    for (const type of ["input", "change"]) {
      input.dispatchEvent(new win.Event(type, { bubbles: true, composed: true }));
    }
    return { count: list.length };
  }
}

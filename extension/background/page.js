/** Access to pages: the in-page agent, the privileged layer and screenshots. */
import { ToolError, sleep, timeout } from "./util.js";

// ── Privileged layer (absent in the lite build) ─────────────────────────────

export const priv = {
  ready: false,
  async init() {
    try {
      const info = await browser.zenMcp.call("ping", 0, {});
      priv.ready = true;
      return info;
    } catch {
      priv.ready = false;
      return null;
    }
  },
  call: (method, tabId, args = {}) => browser.zenMcp.call(method, tabId, args),
  /** For conveniences whose failure should not fail the tool. */
  async soft(method, tabId, args, fallback = null) {
    if (!priv.ready) {
      return fallback;
    }
    try {
      return await priv.call(method, tabId, args);
    } catch (e) {
      console.warn(`zenMcp.${method}:`, e.message);
      return fallback;
    }
  },
};

/** Closes tabs for good, without asking the page. Check canUnload before. */
export async function closeTabs(ids) {
  if (priv.ready) {
    await browser.zenMcp.browser("closeTabs", { tabIds: ids });
  } else {
    await timeout(browser.tabs.remove(ids), 5000, "Zen is asking the user whether to leave a page with unsaved input");
  }
}

/** What undoes every emulation. */
export const RESET = {
  width: 0, height: 0, dpr: 0, colorScheme: "none", userAgent: "", offline: false, language: "", timezone: "", print: false,
};

// ── Agent ───────────────────────────────────────────────────────────────────

const invoke = (name, args) => globalThis.__zenAgent?.run(name, args) ?? null;

async function exec(tabId, frameId, name, args) {
  const target = { tabId, frameIds: [frameId] };
  const run = async () => {
    const [res] = await browser.scripting.executeScript({
      target, func: invoke, args: [name, args ?? {}], injectImmediately: true,
    });
    if (res?.error) {
      throw new Error(res.error.message || String(res.error));
    }
    return res?.result;
  };
  let out = await run();
  if (!out) {
    await browser.scripting.executeScript({ target, files: ["/content/agent.js"], injectImmediately: true });
    await browser.scripting.executeScript({
      target, func: id => globalThis.__zenAgent.setFrame(id), args: [frameId], injectImmediately: true,
    });
    out = await run();
  }
  return out;
}

export async function agent(tabId, name, args, frameId = 0) {
  let out;
  try {
    out = await timeout(
      watchDialog(tabId, exec(tabId, frameId, name, args)), 30000,
      "The page did not respond within 30s. It may be busy or still loading."
    );
  } catch (e) {
    if (e instanceof ToolError) {
      throw e;
    }
    const message = String(e?.message || e);
    if (/Missing host permission|restricted|cannot access|privileged/i.test(message)) {
      const tab = await browser.tabs.get(tabId).catch(() => null);
      throw new ToolError(
        `Cannot access ${tab?.url || "this page"}: Zen does not let extensions touch blank, internal or protected pages. Navigate to a web page first.`
      );
    }
    throw new ToolError(message);
  }
  if (!out) {
    throw new ToolError("The page changed while the action was running. Try again.");
  }
  if (out.error) {
    throw new ToolError(out.error);
  }
  return out.ok;
}

export const frameOfRef = ref => Number(/f(\d+)$/.exec(ref || "")?.[1] || 0);

// ── Dialogs ─────────────────────────────────────────────────────────────────

export const getDialog = tabId => priv.soft("dialog", tabId, {});

export function dialogMessage(d) {
  return (
    `The page is showing a ${d.type} dialog: ${JSON.stringify(d.text)}. It blocks the page until answered. ` +
    `Use computer with action "key" and text "Enter" to accept or "Escape" to dismiss` +
    (d.type === "prompt" ? `; "type" fills in its text field first.` : ".")
  );
}

/** A script that opens alert() never returns, so notice the dialog instead of hanging. */
export async function watchDialog(tabId, promise) {
  if (!priv.ready) {
    return promise;
  }
  let settled = false;
  const mark = () => {
    settled = true;
  };
  promise.then(mark, mark);
  let wait = 60;
  while (!settled) {
    await Promise.race([promise.catch(() => {}), sleep(wait)]);
    wait = Math.min(wait * 1.6, 500);
    if (!settled) {
      const d = await getDialog(tabId);
      if (d) {
        throw new ToolError(dialogMessage(d));
      }
    }
  }
  return promise;
}

// ── Screenshots ─────────────────────────────────────────────────────────────

const MAX_SIDE = 1568;
const MAX_PIXELS = 1.2e6;

/** Size of the coordinate frame that Claude sees for a viewport. */
export function frameFor(width, height) {
  const k = Math.min(1, MAX_SIDE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)));
  return { k, width: Math.round(width * k), height: Math.round(height * k) };
}

export async function viewport(tabId) {
  try {
    const i = await agent(tabId, "info");
    return { ...i, frame: frameFor(i.width, i.height) };
  } catch (e) {
    // Blank tabs refuse scripts but can still be captured.
    const tab = await browser.tabs.get(tabId);
    if (!/^about:blank/.test(tab.url || "about:blank")) {
      throw e;
    }
    const width = tab.width || 1280;
    const height = tab.height || 800;
    return { width, height, scrollX: 0, scrollY: 0, dpr: 1, title: "", url: tab.url, frame: frameFor(width, height) };
  }
}

const indicated = new Map(); // tabId -> hide timer

export async function indicate(tabId, on = true) {
  clearTimeout(indicated.get(tabId));
  if (on) {
    indicated.set(tabId, setTimeout(() => indicate(tabId, false), 15000));
  } else {
    indicated.delete(tabId);
  }
  await agent(tabId, "showIndicator", { on }).catch(() => {});
}

/** Runs fn with the coloured frame out of the page, so that it does not end up in what fn saves. */
export async function withoutIndicator(tabId, fn) {
  const shown = indicated.has(tabId);
  if (shown) {
    await agent(tabId, "showIndicator", { on: false }).catch(() => {});
  }
  try {
    return await fn();
  } finally {
    if (shown) {
      agent(tabId, "showIndicator", { on: true }).catch(() => {});
    }
  }
}

export async function capture(tabId, { rect, scale, format = "jpeg", quality = 82 } = {}) {
  return withoutIndicator(tabId, async () => {
    const opts = { format, scale };
    if (format === "jpeg") {
      opts.quality = quality;
    }
    if (rect) {
      opts.rect = rect;
    }
    const url = await timeout(
      browser.tabs.captureTab(tabId, opts), 20000, "Taking the screenshot timed out"
    );
    return { data: url.slice(url.indexOf(",") + 1), mimeType: `image/${format}`, url };
  });
}

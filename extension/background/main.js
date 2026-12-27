/** Connects to the native host and dispatches its requests. */
import { ToolError, text } from "./util.js";
import { priv } from "./page.js";
import { AREAS, answerPrompt, ask, promptData, settings } from "./policy.js";
import { addTab, badge, dropSession, getSession, listTabs, removeTab, sessionOfTab, sessions } from "./sessions.js";
import { tools } from "./tools.js";

const HOST = "zen_mcp";
let port = null;
let retry = 1000;
let status = { connected: false, error: null };
let identity = null;

async function whoAmI() {
  const stored = await browser.storage.local.get(["deviceId", "name"]);
  if (!stored.deviceId) {
    stored.deviceId = crypto.randomUUID();
    await browser.storage.local.set({ deviceId: stored.deviceId });
  }
  const { os } = await browser.runtime.getPlatformInfo();
  return { deviceId: stored.deviceId, name: stored.name || "Zen", os };
}

async function hello() {
  identity = await whoAmI();
  port?.postMessage({
    type: "hello", ...identity, version: browser.runtime.getManifest().version, trustedInput: priv.ready,
  });
}

function connect() {
  const p = browser.runtime.connectNative(HOST);
  port = p;
  const chunks = new Map();
  p.onMessage.addListener(msg => {
    if (msg.type === "chunk") {
      // The browser caps a single native message at 1 MB.
      const parts = chunks.get(msg.key) || [];
      parts[msg.index] = msg.data;
      chunks.set(msg.key, parts);
      if (msg.last) {
        chunks.delete(msg.key);
        receive(JSON.parse(parts.join("")));
      }
      return;
    }
    receive(msg);
  });
  p.onDisconnect.addListener(() => {
    if (port !== p) {
      return;
    }
    port = null;
    status = { connected: false, error: p.error?.message || "The helper process stopped" };
    for (const id of [...sessions.keys()]) {
      sessions.get(id).connected = false;
    }
    badge();
    setTimeout(connect, retry);
    retry = Math.min(retry * 2, 60000);
  });
  hello();
}

async function receive(msg) {
  switch (msg.type) {
    case "ready":
      status = { connected: true, error: null };
      retry = 1000;
      break;
    case "gone":
      dropSession(msg.session);
      break;
    case "request": {
      const reply = await handle(msg);
      port?.postMessage({ type: "response", id: msg.id, ...reply });
      break;
    }
  }
}

async function handle({ method, params, session: sessionId, label }) {
  try {
    if (method === "pair") {
      const answer = await ask({ kind: "pair", session: label, name: identity.name }, 118000);
      if (answer?.name) {
        await browser.storage.local.set({ name: answer.name });
        await hello();
      }
      return { result: { accepted: !!answer?.accept, ...identity } };
    }
    if (!Object.hasOwn(tools, method)) {
      throw new ToolError(`Unknown tool ${method}`);
    }
    const session = getSession(sessionId, label);
    if (session.stopped) {
      throw new ToolError("The user pressed Stop in Zen. Do not continue until they resume the session from the Zen MCP toolbar button.");
    }
    const content = await tools[method](session, params || {});
    for (const note of session.notes.splice(0)) {
      content.push(text(`Note: ${note}`));
    }
    return { result: content };
  } catch (e) {
    if (!(e instanceof ToolError)) {
      console.error(method, e);
    }
    return { error: e?.message || String(e) };
  }
}

// ── Toolbar popup and prompt window ─────────────────────────────────────────

const ui = {
  async state() {
    const [active] = await browser.tabs.query({ active: true, currentWindow: true });
    return {
      status, trusted: priv.ready, settings: await settings(), areas: AREAS, name: identity?.name,
      tab: active && { id: active.id, title: active.title, url: active.url, session: sessionOfTab(active.id)?.id ?? null },
      sessions: await Promise.all([...sessions.values()].map(async s => ({
        id: s.id, number: s.number, label: s.label, stopped: s.stopped, connected: s.connected, tabs: await listTabs(s),
      }))),
    };
  },
  share: ({ sessionId, tabId }) => {
    const s = sessions.get(sessionId);
    if (s) {
      addTab(s, tabId);
      s.lent.add(tabId);
      s.notes.push(`The user shared a tab with this session: tabId ${tabId}`);
    }
  },
  unshare: ({ tabId }) => {
    const s = sessionOfTab(tabId);
    if (s) {
      removeTab(s, tabId);
    }
  },
  stop: ({ sessionId, stopped }) => {
    const s = sessions.get(sessionId);
    if (s) {
      s.stopped = stopped;
      badge();
    }
  },
  settings: ({ ask: asks, allowed, blocked, areas }) => {
    const change = Object.fromEntries(
      Object.entries({ ask: asks, allowed, blocked, areas }).filter(([, v]) => v !== undefined)
    );
    return browser.storage.local.set(change);
  },
  prompt: ({ id }) => promptData(id),
  answer: ({ id, value }) => answerPrompt(id, value),
};

browser.runtime.onMessage.addListener((msg, sender) => {
  // Only our own pages: content scripts must not reach these.
  if (sender.envType !== "addon_child" && !sender.url?.startsWith(browser.runtime.getURL(""))) {
    return undefined;
  }
  return Object.hasOwn(ui, msg?.type) ? Promise.resolve(ui[msg.type](msg)) : undefined;
});

browser.menus.create({ id: "share", title: "Partilhar com o Claude", contexts: ["tab"] });
browser.menus.onClicked.addListener((info, tab) => {
  const latest = [...sessions.values()].filter(s => s.connected).pop();
  if (info.menuItemId === "share" && latest) {
    ui.share({ sessionId: latest.id, tabId: tab.id });
  }
});

(async () => {
  await priv.init();
  if (priv.ready) {
    browser.zenMcp.onEvent.addListener(async (tabId, name, data) => {
      const { monitors } = await import("./sessions.js");
      if (name === "console") {
        monitors.get(tabId)?.log(data);
      } else if (name === "picker") {
        const s = sessionOfTab(tabId);
        if (s) {
          s.picker = { tabId, frameId: data.frameId, multiple: data.multiple };
        }
      }
    });
  }
  connect();
})();

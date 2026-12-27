/** One session per connected Claude process, each with its own set of tabs. */
import { ToolError, hostOf } from "./util.js";
import { RESET, priv } from "./page.js";
import { Monitor } from "./monitor.js";

export const sessions = new Map();
export const monitors = new Map(); // tabId -> Monitor
export const emulated = new Map(); // tabId -> what the tab pretends to be
let nextNumber = 1;

export function getSession(id, label) {
  let s = sessions.get(id);
  if (!s) {
    s = {
      id, number: nextNumber++, label: label || "Claude", tabs: new Set(), hosts: new Set(), areas: new Set(),
      notes: [], recording: null, lent: new Set(), stopped: false, connected: true,
    };
    sessions.set(id, s);
  }
  s.connected = true;
  if (label) {
    s.label = label;
  }
  badge();
  return s;
}

export function sessionOfTab(tabId) {
  for (const s of sessions.values()) {
    if (s.tabs.has(tabId)) {
      return s;
    }
  }
  return null;
}

export function dropSession(id) {
  const s = sessions.get(id);
  if (!s) {
    return;
  }
  s.connected = false;
  for (const tabId of s.tabs) {
    release(tabId);
  }
  sessions.delete(id);
  badge();
}

export function addTab(session, tabId) {
  const owner = sessionOfTab(tabId);
  if (owner && owner !== session) {
    owner.tabs.delete(tabId);
  }
  session.tabs.add(tabId);
  browser.tabs.update(tabId, { autoDiscardable: false }).catch(() => {});
  if (!monitors.has(tabId)) {
    monitors.set(tabId, new Monitor(tabId));
  }
  badge();
}

export function removeTab(session, tabId) {
  session.tabs.delete(tabId);
  session.lent.delete(tabId);
  release(tabId);
  badge();
}

function release(tabId) {
  monitors.get(tabId)?.stop();
  monitors.delete(tabId);
  browser.tabs.update(tabId, { autoDiscardable: true }).catch(() => {});
  priv.soft("setActive", tabId, { active: false });
  if (emulated.delete(tabId)) {
    priv.soft("emulate", tabId, RESET);
  }
}

/** A space may be locked after the user lent one of its tabs. */
const isLocked = async tabId => priv.ready && (await browser.zenMcp.browser("tabLocked", { tabId }).catch(() => false));

/** Every tool that touches a page comes through here. */
export async function requireTab(session, tabId) {
  if (typeof tabId !== "number") {
    throw new ToolError("tabId is required. Call tabs_context_mcp to get valid tab IDs.");
  }
  if (!session.tabs.has(tabId)) {
    throw new ToolError(
      `Tab ${tabId} is not in this session's group. Call tabs_context_mcp for valid IDs, or ask the user to share the tab from the Zen MCP toolbar button.`
    );
  }
  const tab = await browser.tabs.get(tabId).catch(() => null);
  if (!tab) {
    session.tabs.delete(tabId);
    throw new ToolError(`Tab ${tabId} was closed.`);
  }
  if (await isLocked(tabId)) {
    throw new ToolError(`Tab ${tabId} is in a space that the user has locked. Only they can unlock it.`);
  }
  return tab;
}

export async function listTabs(session) {
  const out = [];
  for (const id of session.tabs) {
    const t = await browser.tabs.get(id).catch(() => null);
    if (t && (await isLocked(id))) {
      out.push({ tabId: t.id, title: "(in a locked space)", url: "" });
    } else if (t) {
      out.push({ tabId: t.id, title: t.title || "", url: t.url || "about:blank" });
    } else {
      session.tabs.delete(id);
    }
  }
  return out;
}

export async function createTab(session, url = "about:blank") {
  const tab = await browser.tabs.create({ url, active: false });
  addTab(session, tab.id);
  return tab;
}

export function badge() {
  const n = [...sessions.values()].filter(s => s.connected && !s.stopped).length;
  browser.browserAction.setBadgeText({ text: n ? String(n) : "" });
  browser.browserAction.setBadgeBackgroundColor({ color: "#f76f53" });
}

// Tabs that a session's page opens join the session, without taking the user
// away from the tab they are looking at.
browser.tabs.onCreated.addListener(async tab => {
  const session = tab.openerTabId !== undefined && sessionOfTab(tab.openerTabId);
  if (!session) {
    return;
  }
  addTab(session, tab.id);
  session.notes.push(`A new tab opened from tab ${tab.openerTabId}: tabId ${tab.id}`);
});

browser.tabs.onActivated.addListener(async ({ tabId, previousTabId }) => {
  if (!(previousTabId >= 0) || !sessionOfTab(tabId) || sessionOfTab(previousTabId)) {
    return;
  }
  const tab = await browser.tabs.get(tabId).catch(() => null);
  if (tab && Date.now() - (recentlyDriven.get(tab.openerTabId) || 0) < 3000 && !adopted.has(tabId)) {
    adopted.add(tabId);
    browser.tabs.update(previousTabId, { active: true }).catch(() => {});
  }
});
const adopted = new Set();
export const recentlyDriven = new Map(); // tabId -> time of the last action

browser.tabs.onRemoved.addListener(tabId => {
  adopted.delete(tabId);
  emulated.delete(tabId);
  recentlyDriven.delete(tabId);
  monitors.get(tabId)?.stop();
  monitors.delete(tabId);
  for (const s of sessions.values()) {
    s.tabs.delete(tabId);
    s.lent.delete(tabId);
  }
});

browser.webNavigation.onCommitted.addListener(({ tabId, frameId, url }) => {
  const m = monitors.get(tabId);
  if (m) {
    if (frameId === 0) {
      m.navigated(hostOf(url));
      const dpr = emulated.get(tabId)?.dpr;
      if (dpr) {
        // Gecko forgets this one, and only this one, with each new page.
        priv.soft("emulate", tabId, { dpr });
      }
    }
    m.watchFrame(frameId);
  }
});

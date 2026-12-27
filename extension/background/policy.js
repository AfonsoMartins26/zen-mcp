/** Which sites and parts of Zen Claude may touch, and the small window that asks the user. */
import { ToolError, hostOf, isBlank } from "./util.js";

const DEFAULTS = { ask: true, allowed: [], blocked: [], areas: [] };

export async function settings() {
  return { ...DEFAULTS, ...(await browser.storage.local.get(Object.keys(DEFAULTS))) };
}

const pending = new Map(); // id -> {resolve, data, windowId}
let nextId = 1;

/** Opens the prompt window and resolves with the user's answer, or null if closed. */
export async function ask(data, ms = 110000) {
  const id = String(nextId++);
  let resolve;
  const answer = new Promise(r => {
    resolve = r;
  });
  const entry = { resolve, data, windowId: null };
  pending.set(id, entry);
  const timer = setTimeout(() => resolve(null), ms);
  try {
    const win = await browser.windows.create({
      url: browser.runtime.getURL(`ui/prompt.html?id=${id}`), type: "popup", width: 440, height: 340,
    });
    entry.windowId = win.id;
    return await answer;
  } finally {
    clearTimeout(timer);
    pending.delete(id);
    if (entry.windowId !== null) {
      browser.windows.remove(entry.windowId).catch(() => {});
    }
  }
}

browser.windows.onRemoved.addListener(windowId => {
  for (const p of pending.values()) {
    if (p.windowId === windowId) {
      p.windowId = null;
      p.resolve(null);
    }
  }
});

export const promptData = id => pending.get(id)?.data ?? null;
export const answerPrompt = (id, value) => pending.get(id)?.resolve(value);

const asking = new Map(); // session+host -> promise

export async function ensureAllowed(session, url) {
  if (isBlank(url)) {
    return;
  }
  const scheme = url.split(":")[0];
  if (!["http", "https", "file"].includes(scheme)) {
    throw new ToolError(`Pages with the "${scheme}:" scheme are off limits: Zen protects them from extensions.`);
  }
  const host = hostOf(url);
  const { ask: asks, allowed, blocked } = await settings();
  if (blocked.includes(host)) {
    throw new ToolError(`The user has blocked Claude on ${host}. Do not try to work around this.`);
  }
  if (!asks || allowed.includes(host) || session.hosts.has(host)) {
    return;
  }
  const key = `${session.id} ${host}`;
  if (!asking.has(key)) {
    asking.set(key, ask({ kind: "site", host, session: session.label }).finally(() => asking.delete(key)));
  }
  const answer = await asking.get(key);
  if (answer === "always") {
    const now = await settings();
    await browser.storage.local.set({ allowed: [...new Set([...now.allowed, host])] });
  } else if (answer === "once") {
    session.hosts.add(host);
  } else {
    throw new ToolError(
      answer === "deny"
        ? `The user declined to let Claude act on ${host}.`
        : `No answer to the request to act on ${host}. Ask the user to approve it in the Zen MCP window, then try again.`
    );
  }
}

/** Parts of the browser that hold the user's own things. Asked for once, apart from the sites. */
export const AREAS = {
  tabs: "ver e organizar os teus separadores, espaços, pastas e janelas",
  bookmarks: "ver e alterar os teus favoritos",
  history: "consultar o teu histórico",
  downloads: "ver as tuas transferências e descarregar ficheiros",
  settings: "ver e mudar definições do Zen, extensões e mods",
};

export async function ensureArea(session, area) {
  const { areas } = await settings();
  if (areas.includes(area) || session.areas.has(area)) {
    return;
  }
  const key = `${session.id} area:${area}`;
  if (!asking.has(key)) {
    asking.set(key, ask({ kind: "area", what: AREAS[area], session: session.label }).finally(() => asking.delete(key)));
  }
  const answer = await asking.get(key);
  if (answer === "always") {
    const now = await settings();
    await browser.storage.local.set({ areas: [...new Set([...now.areas, area])] });
  } else if (answer === "once") {
    session.areas.add(area);
  } else {
    throw new ToolError(
      answer === "deny"
        ? `The user declined to give this session access to their ${area}. Do not look for another way.`
        : `No answer to the request for access to the user's ${area}. Ask them to approve it in the Zen MCP window, then try again.`
    );
  }
}

/** For what cannot be undone: asked every time, whatever was allowed before. */
export async function confirm(session, title, body, yes) {
  const answer = await ask({ kind: "confirm", title, text: body, yes, session: session.label });
  if (answer !== true) {
    throw new ToolError(answer === false ? "The user did not confirm, so nothing was changed." : "No answer to the confirmation in the Zen MCP window, so nothing was changed.");
  }
}

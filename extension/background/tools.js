/** The tools, by name. Each returns MCP content blocks. */
import { ToolError, hostOf, isBlank, redactUrl, redactValue, serial, sleep, text, timeout } from "./util.js";
import {
  agent, capture, closeTabs, dialogMessage, frameOfRef, getDialog, indicate, priv, viewport, watchDialog,
} from "./page.js";
import * as input from "./input.js";
import { browserTools } from "./browser-tools.js";
import { ensureAllowed } from "./policy.js";
import { addFrame, download, exportGif } from "./gif.js";
import { createTab, listTabs, monitors, recentlyDriven, removeTab, requireTab } from "./sessions.js";

const DEFAULT_CHARS = 50000;

function clip(str, max = DEFAULT_CHARS, hint = "") {
  if (str.length <= max) {
    return str;
  }
  const at = str.lastIndexOf("\n", max);
  return `${str.slice(0, at > max / 2 ? at : max)}\n\n[Output truncated: ${str.length} characters in total. ${hint}]`;
}

async function tabContext(session) {
  return JSON.stringify({ availableTabs: await listTabs(session), tabGroupId: session.number }, null, 2);
}

/** Checks the tab, its site and any open dialog, then marks the tab as in use. */
async function open(session, tabId, { dialogOk = false } = {}) {
  const tab = await requireTab(session, tabId);
  await ensureAllowed(session, tab.url);
  if (!dialogOk) {
    const d = await getDialog(tabId);
    if (d) {
      throw new ToolError(dialogMessage(d));
    }
  }
  recentlyDriven.set(tabId, Date.now());
  await priv.soft("setActive", tabId, { active: true });
  clearTimeout(idle.get(tabId));
  idle.set(tabId, setTimeout(() => {
    idle.delete(tabId);
    priv.soft("setActive", tabId, { active: false });
  }, 30000));
  return tab;
}
const idle = new Map();

/** Waits for a load that the last action may have started. */
async function settle(tabId, first = 150, max = 8000) {
  await sleep(first);
  const end = Date.now() + max;
  while (Date.now() < end) {
    const tab = await browser.tabs.get(tabId).catch(() => null);
    if (!tab || tab.status !== "loading") {
      return;
    }
    await sleep(100);
  }
}

// ── computer ────────────────────────────────────────────────────────────────

const CLICKS = {
  left_click: { button: 0, count: 1, verb: "Clicked" },
  right_click: { button: 2, count: 1, verb: "Right-clicked" },
  double_click: { button: 0, count: 2, verb: "Double-clicked" },
  triple_click: { button: 0, count: 3, verb: "Triple-clicked" },
};

function point(value, name) {
  if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isFinite)) {
    throw new ToolError(`${name} must be [x, y]`);
  }
  return { x: value[0], y: value[1] };
}

/** Screenshot pixels to CSS pixels. */
function toCss(vp, p, name = "coordinate") {
  const { width, height, k } = vp.frame;
  if (p.x < 0 || p.y < 0 || p.x > width || p.y > height) {
    throw new ToolError(`${name} (${p.x}, ${p.y}) is outside the ${width}x${height} viewport`);
  }
  return { x: Math.min(p.x / k, vp.width - 1), y: Math.min(p.y / k, vp.height - 1) };
}

async function aim(tabId, { coordinate, ref }, what) {
  if (ref && coordinate) {
    throw new ToolError("Give either ref or coordinate, not both");
  }
  const vp = await viewport(tabId);
  if (ref) {
    const frameId = frameOfRef(ref);
    const p = await agent(tabId, "locate", { ref }, frameId);
    let top = p;
    if (frameId) {
      const inner = await agent(tabId, "info", {}, frameId);
      top = { x: p.x + inner.screenX - vp.screenX, y: p.y + inner.screenY - vp.screenY };
    }
    return { ...p, frameId, top, vp, name: ref };
  }
  if (!coordinate) {
    throw new ToolError(`${what} needs a coordinate or a ref`);
  }
  const shot = point(coordinate, "coordinate");
  const top = toCss(vp, shot);
  const p = await input.targetAt(tabId, top.x, top.y);
  const under = await agent(tabId, "at", { x: p.x, y: p.y }, p.frameId);
  return { ...p, ...under, top, vp, name: `(${shot.x}, ${shot.y})` };
}

let shotCount = 0;

async function computer(session, args) {
  const { action, tabId } = args;
  const isKeyboard = action === "key" || action === "type";
  await open(session, tabId, { dialogOk: isKeyboard || action === "wait" });
  const label = args.action_summary;

  if (CLICKS[action]) {
    const { button, count, verb } = CLICKS[action];
    const mods = input.parseModifiers(args.modifiers);
    const t = await aim(tabId, args, action);
    if (t.kind === "file") {
      throw new ToolError(`That is a file input (${t.ref}); clicking it opens a native picker. Use file_upload with this ref instead.`);
    }
    if (t.kind === "select" && button === 0) {
      throw new ToolError(`That is a native dropdown (${t.ref}), whose menu is drawn outside the page. Use form_input with this ref and the option to choose.`);
    }
    session.picker = null;
    await input.click(tabId, t, { button, count, mods });
    await settle(tabId);
    indicate(tabId);
    await addFrame(session, tabId, { label: label || `${verb}`, click: t.top });
    let out = `${verb} ${t.name}`;
    if (t.covered) {
      out += `. Note: another element is on top at that point: ${t.covered}`;
    }
    if (session.picker?.tabId === tabId) {
      out += `. The page tried to open a file picker, which was suppressed. Use file_upload with ref "ref_picker" to provide the file${session.picker.multiple ? "s" : ""}.`;
    }
    return [text(out)];
  }

  switch (action) {
    case "hover": {
      const t = await aim(tabId, args, "hover");
      await input.hover(tabId, t);
      await sleep(200);
      await addFrame(session, tabId, { label: label || "Hover", click: t.top });
      return [text(`Hovered over ${t.name}`)];
    }

    case "left_click_drag": {
      const vp = await viewport(tabId);
      const from = toCss(vp, point(args.start_coordinate, "start_coordinate"), "start_coordinate");
      const to = toCss(vp, point(args.coordinate, "coordinate"));
      await input.drag(tabId, from, to);
      await settle(tabId);
      indicate(tabId);
      await addFrame(session, tabId, { label: label || "Drag", from, to });
      return [text(`Dragged from (${args.start_coordinate.join(", ")}) to (${args.coordinate.join(", ")})`)];
    }

    case "type": {
      if (typeof args.text !== "string" || !args.text) {
        throw new ToolError("text is required for the type action");
      }
      const d = await getDialog(tabId);
      if (d) {
        if (d.type !== "prompt") {
          throw new ToolError(dialogMessage(d));
        }
        await priv.call("closeDialog", tabId, { text: args.text });
        return [text(`Filled in the prompt dialog. Press Enter to accept it.`)];
      }
      await input.typeText(tabId, args.text);
      await settle(tabId, 60);
      indicate(tabId);
      await addFrame(session, tabId, { label: label || "Type text" });
      return [text(`Typed ${args.text.length} characters`)];
    }

    case "key": {
      const keys = input.parseKeys(args.text || "");
      const repeat = Math.min(100, Math.max(1, Math.round(args.repeat || 1)));
      const d = await getDialog(tabId);
      if (d) {
        const key = keys[0].key;
        if (key !== "Enter" && key !== "Escape") {
          throw new ToolError(dialogMessage(d));
        }
        await priv.call("closeDialog", tabId, { accept: key === "Enter" });
        await settle(tabId, 250);
        return [text(`${key === "Enter" ? "Accepted" : "Dismissed"} the ${d.type} dialog: ${JSON.stringify(d.text)}`)];
      }
      for (let i = 0; i < repeat; i++) {
        for (const k of keys) {
          if (k.reload) {
            await browser.tabs.reload(tabId);
            await settle(tabId, 300, 20000);
          } else {
            await input.pressKeys(tabId, [k]);
          }
        }
      }
      await settle(tabId, 100);
      indicate(tabId);
      await addFrame(session, tabId, { label: label || `Press ${args.text}` });
      return [text(`Pressed ${args.text}${repeat > 1 ? ` ${repeat} times` : ""}`)];
    }

    case "wait": {
      if (typeof args.duration !== "number") {
        throw new ToolError("duration is required for the wait action");
      }
      const s = Math.min(10, Math.max(0, args.duration));
      await sleep(s * 1000);
      await addFrame(session, tabId, { label: label || "Wait" });
      return [text(`Waited for ${s} second${s === 1 ? "" : "s"}`)];
    }

    case "scroll": {
      const vp = await viewport(tabId);
      const at = args.coordinate
        ? toCss(vp, point(args.coordinate, "coordinate"))
        : { x: vp.width / 2, y: vp.height / 2 };
      const n = Math.min(10, Math.max(1, args.scroll_amount ?? 3)) * 100;
      const dir = { up: [0, -n], down: [0, n], left: [-n, 0], right: [n, 0] }[args.scroll_direction];
      if (!dir) {
        throw new ToolError("scroll_direction must be up, down, left or right");
      }
      const p = await input.targetAt(tabId, at.x, at.y);
      const moved = await input.scroll(tabId, p, dir[0], dir[1], input.parseModifiers(args.modifiers));
      indicate(tabId);
      await addFrame(session, tabId, { label: label || `Scroll ${args.scroll_direction}` });
      return [text(moved
        ? `Scrolled ${args.scroll_direction} by ${n / 100} ticks`
        : `Nothing scrolled: there is no more content in that direction (${args.scroll_direction}) at that point`)];
    }

    case "scroll_to": {
      if (!args.ref) {
        throw new ToolError("ref is required for scroll_to");
      }
      await agent(tabId, "scrollTo", { ref: args.ref }, frameOfRef(args.ref));
      await sleep(100);
      await addFrame(session, tabId, { label: label || "Scroll to element" });
      return [text(`Scrolled to ${args.ref}`)];
    }

    case "screenshot":
    case "zoom":
      return shoot(tabId, args);

    default:
      throw new ToolError(`Unknown action "${action}"`);
  }
}

async function shoot(tabId, args) {
  const vp = await viewport(tabId);
  const user = Math.min(1, Math.max(0.1, args.scale ?? 1));
  const imageId = `ss_${Date.now().toString(36)}${(shotCount++).toString(36)}`;
  const { frame } = vp;
  let shot;
  let info;
  if (args.action === "zoom") {
    const r = args.region;
    if (!Array.isArray(r) || r.length !== 4 || !r.every(Number.isFinite) || r[2] <= r[0] || r[3] <= r[1]) {
      throw new ToolError("region must be [x0, y0, x1, y1] with x1 > x0 and y1 > y0");
    }
    const a = toCss(vp, { x: Math.max(0, r[0]), y: Math.max(0, r[1]) }, "region");
    const width = Math.min(r[2] / frame.k, vp.width) - a.x;
    const height = Math.min(r[3] / frame.k, vp.height) - a.y;
    const scale = Math.min(4, 1400 / width, Math.sqrt(1.1e6 / (width * height))) * user;
    shot = await capture(tabId, {
      rect: { x: a.x + vp.scrollX, y: a.y + vp.scrollY, width, height }, scale, format: "png",
    });
    info = `Zoomed into region (${r.join(", ")})`;
  } else {
    shot = await capture(tabId, { scale: frame.k * user });
    info = `Screenshot of the ${frame.width}x${frame.height} viewport`;
    if (user !== 1) {
      info += ` at scale ${user}. Coordinates are still in the ${frame.width}x${frame.height} frame`;
    }
  }
  return [text(`${info} - ID: ${imageId}`), { type: "image", data: shot.data, mimeType: shot.mimeType, imageId }];
}

// ── Reading ─────────────────────────────────────────────────────────────────

async function readPage(session, { tabId, filter = "all", depth = 15, ref_id: refId, max_chars: max }) {
  await open(session, tabId);
  const opts = { filter, depth };
  const splice = async (tree, level) => {
    const marks = [...tree.matchAll(/\u0001FRAME:(\d+):(\d+)\u0001/g)];
    for (const [mark, id, indent] of marks) {
      let inner = "";
      if (level < 4) {
        inner = await agent(tabId, "readPage", opts, Number(id)).catch(() => "");
        inner = await splice(inner || "", level + 1);
      }
      const pad = " ".repeat(Number(indent));
      const body = inner.split("\n").filter(Boolean).map(l => pad + l).join("\n");
      tree = tree.replace(mark, () => body);
    }
    return tree;
  };
  const raw = await agent(tabId, "readPage", { ...opts, refId }, frameOfRef(refId));
  const tree = (await splice(raw, 0)).split("\n").filter(l => l.trim()).join("\n");
  const vp = await viewport(tabId);
  const body = tree || (filter === "interactive" ? "(no interactive elements on screen)" : "(empty page)");
  return [text(
    clip(body, max, "Pass a larger max_chars, or use depth or ref_id to focus on part of the page.") +
    `\n\nViewport: ${vp.frame.width}x${vp.frame.height}`
  )];
}

async function find(session, { tabId, query }) {
  if (!query?.trim()) {
    throw new ToolError("query is required");
  }
  await open(session, tabId);
  const frames = (await browser.webNavigation.getAllFrames({ tabId })) || [{ frameId: 0 }];
  const lists = await Promise.all(
    frames.slice(0, 20).map(f => agent(tabId, "find", { query }, f.frameId).catch(e => {
      if (f.frameId === 0) {
        throw e;
      }
      return [];
    }))
  );
  const all = lists.flat().sort((a, b) => b.score - a.score);
  const best = all[0]?.score || 0;
  const good = all.filter(r => r.score >= best * 0.45);
  if (!good.length) {
    return [text(
      `No elements match ${JSON.stringify(query)}. Matching is by words and element type, so try the text that is on the page, or call read_page with filter "interactive".`
    )];
  }
  const shown = good.slice(0, 20);
  const more = good.length > 20 ? `\n\nMore than 20 elements match; showing the best 20. Use a more specific query to narrow it down.` : "";
  return [text(`Found ${shown.length} matching element${shown.length === 1 ? "" : "s"}, best first:\n\n${shown.map(r => `- ${r.ref}: ${r.text.replace(` [${r.ref}]`, "")}`).join("\n")}${more}`)];
}

async function getPageText(session, { tabId, max_chars: max }) {
  await open(session, tabId);
  const p = await agent(tabId, "pageText");
  if (!p.text) {
    return [text(`Title: ${p.title}\nURL: ${p.url}\n\nThe page has no visible text. Take a screenshot to see it.`)];
  }
  return [text(`Title: ${p.title}\nURL: ${p.url}\nSource element: <${p.source}>\n---\n${clip(p.text, max, "Pass a larger max_chars to read more.")}`)];
}

async function readConsole(session, { tabId, pattern, limit = 100, onlyErrors, clear }) {
  await open(session, tabId, { dialogOk: true });
  const m = monitors.get(tabId);
  await m.pullLite();
  let re = null;
  if (pattern) {
    try {
      re = new RegExp(pattern, "i");
    } catch {
      throw new ToolError(`Invalid regular expression: ${pattern}`);
    }
  }
  const hits = m.console.filter(e =>
    (!onlyErrors || e.level === "error" || e.level === "exception") && (!re || re.test(e.text) || re.test(e.level))
  );
  if (clear) {
    m.console = [];
  }
  if (!hits.length) {
    return [text(`No console messages${pattern || onlyErrors ? " match" : ""} in this tab.`)];
  }
  const shown = hits.slice(-limit);
  const line = e =>
    `[${new Date(e.time).toISOString().slice(11, 23)}] ${e.level.toUpperCase()}${e.source ? ` (${redactUrl(e.source)})` : ""}: ${e.text}`;
  return [text(clip(
    `Found ${hits.length} console message${hits.length === 1 ? "" : "s"}${shown.length < hits.length ? `, showing the last ${shown.length}` : ""}:\n\n${shown.map(line).join("\n")}`
  ))];
}

async function readNetwork(session, { tabId, urlPattern, limit = 100, clear }) {
  await open(session, tabId, { dialogOk: true });
  const m = monitors.get(tabId);
  const all = [...m.requests.values()].map(r => ({ ...r, url: redactUrl(r.url) }));
  const hits = all.filter(r => !urlPattern || r.url.includes(urlPattern));
  if (clear) {
    m.requests.clear();
  }
  if (!hits.length) {
    return [text(`No network requests${urlPattern ? ` match ${JSON.stringify(urlPattern)}` : ""} in this tab. Requests are recorded from the moment the tab joins the session.`)];
  }
  const shown = hits.slice(-limit);
  return [text(clip(
    `Found ${hits.length} network request${hits.length === 1 ? "" : "s"}${shown.length < hits.length ? `, showing the last ${shown.length}` : ""}:\n\n` +
    shown.map(r => `${r.method} ${r.url}\n  status: ${r.status}, type: ${r.type}${r.ms !== undefined ? `, ${r.ms}ms` : ""}`).join("\n")
  ))];
}

async function javascript(session, { action, text: code, tabId }) {
  if (action !== "javascript_exec") {
    throw new ToolError('action must be "javascript_exec"');
  }
  if (typeof code !== "string" || !code.trim()) {
    throw new ToolError("text must hold the JavaScript to run");
  }
  await open(session, tabId);
  let out;
  if (priv.ready) {
    out = await timeout(
      watchDialog(tabId, priv.call("evaluate", tabId, { code, timeout: 45000 })), 50000,
      "The script did not finish within 50s"
    );
  } else {
    const [res] = await timeout(watchDialog(tabId, browser.scripting.executeScript({
      target: { tabId }, world: "MAIN", args: [code],
      func: async src => {
        const plain = (_, x) =>
          x instanceof Map || x instanceof Set ? [...x]
            : x instanceof Element ? x.cloneNode(false).outerHTML
              : typeof x === "bigint" ? `${x}n` : x;
        const show = v => {
          if (v instanceof Element) {
            return plain(null, v);
          }
          return typeof v === "string" ? v : v === undefined ? "undefined" : JSON.stringify(v, plain, 2) ?? String(v);
        };
        try {
          let v;
          try {
            v = (0, eval)(src);
          } catch (e) {
            if (!(e instanceof SyntaxError)) {
              throw e;
            }
            const AsyncFunction = (async () => {}).constructor;
            try {
              v = new AsyncFunction(`return (${src}\n)`)();
            } catch {
              // Return the last expression, if a clean split before it exists.
              let body = src;
              const starts = [...src.matchAll(/[;\n}]/g)].map(m => m.index + 1).reverse().slice(0, 300);
              for (const at of starts) {
                const tail = src.slice(at).trim().replace(/;$/, "");
                if (!tail || /^[-+*/%&|^=<>?:.,([`]/.test(tail)) {
                  continue;
                }
                const split = `${src.slice(0, at)}\nreturn (${tail}\n)`;
                try {
                  new AsyncFunction(src.slice(0, at));
                  new AsyncFunction(split);
                  body = split;
                  break;
                } catch {}
              }
              v = new AsyncFunction(body)();
            }
          }
          return { value: show(await v) };
        } catch (e) {
          return { error: `${e?.name || "Error"}: ${e?.message ?? e}` };
        }
      },
    })), 50000, "The script did not finish within 50s");
    out = res?.result ?? { error: "The script returned nothing" };
  }
  recentlyDriven.set(tabId, Date.now());
  if (out.error) {
    throw new ToolError(out.error);
  }
  return [text(clip(redactValue(out.value, code)))];
}

// ── Navigating and tabs ─────────────────────────────────────────────────────

function normalizeUrl(raw) {
  const url = raw.trim();
  if (/^(javascript|data|blob|about|chrome|resource|moz-extension|view-source|file):/i.test(url) && url !== "about:blank") {
    throw new ToolError(`Cannot navigate to ${url.split(":")[0]}: URLs`);
  }
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(url) || url === "about:blank") {
    return url;
  }
  if (/^(localhost|127\.0\.0\.1|\[::1\]|[\w-]+\.localhost)(:\d+)?(\/|$)/i.test(url)) {
    return `http://${url}`;
  }
  return `https://${url}`;
}

/** Resolves a path, such as "/basket" or "?page=2", against the page the tab is on. */
async function fullUrl(session, url, tabId) {
  const path = url.trim();
  if (!/^(\.{0,2}\/|[?#])/.test(path)) {
    return normalizeUrl(path);
  }
  const page = tabId === undefined ? null : (await requireTab(session, tabId)).url;
  if (!page || isBlank(page)) {
    throw new ToolError(`"${path}" is only a path. Give the full address, or the tabId of a tab already on that site.`);
  }
  return normalizeUrl(new URL(path, page).href);
}

// NS_BINDING_ABORTED. Also seen when a load restarts in another process.
const ABORTED = /ABORTED|0x804b0002|2152398850/i;

/** Resolves once the top frame has moved on and finished loading. */
function watchLoad(tabId, target, ms = 25000) {
  const wn = browser.webNavigation;
  let moved = false;
  let failure = null;
  let failedAt = 0;
  // A tab that was just created still reports the load of its own blank page.
  const top = fn => d => d.tabId === tabId && d.frameId === 0 && (isBlank(target) || !isBlank(d.url)) && fn(d);
  const onMove = top(() => {
    moved = true;
  });
  const onError = top(d => {
    failure = d.error;
    failedAt = Date.now();
  });
  const moves = [wn.onCommitted, wn.onReferenceFragmentUpdated, wn.onHistoryStateUpdated];
  moves.forEach(e => e.addListener(onMove));
  wn.onErrorOccurred.addListener(onError);
  const stop = () => {
    moves.forEach(e => e.removeListener(onMove));
    wn.onErrorOccurred.removeListener(onError);
  };
  const done = (async () => {
    const end = Date.now() + ms;
    try {
      while (Date.now() < end) {
        await sleep(50);
        const tab = await browser.tabs.get(tabId);
        // Error pages are committed too, so a failure takes precedence.
        const aborted = failure && ABORTED.test(failure);
        if (failure && tab.status === "complete" && (!aborted || (!moved && Date.now() - failedAt > 1500))) {
          return { error: failure };
        }
        if (moved && tab.status === "complete") {
          return { ok: true };
        }

        const d = await getDialog(tabId);
        if (d) {
          return { dialog: d };
        }
      }
      return { slow: true };
    } finally {
      stop();
    }
  })();
  return done;
}

async function navigate(session, args) {
  const { url, newTab, force } = args;
  if (typeof url !== "string" || !url.trim()) {
    throw new ToolError("url is required");
  }
  const history = url === "back" || url === "forward" ? url : null;
  let { tabId } = args;
  if (history && (tabId === undefined || newTab)) {
    throw new ToolError(`tabId is required for "${history}"`);
  }
  const target = history ? null : await fullUrl(session, url, tabId);
  if (target) {
    await ensureAllowed(session, target);
  }
  if (newTab) {
    tabId = (await createTab(session)).id;
  } else if (tabId === undefined) {
    tabId = (await listTabs(session))[0]?.tabId ?? (await createTab(session)).id;
  }

  return serial(tabId, async () => {
    await requireTab(session, tabId);
    recentlyDriven.set(tabId, Date.now());
    if (!history || !force) {
      const free = await priv.soft("canUnload", tabId, {}, true);
      if (!free && !force) {
        throw new ToolError(
          "The page has unsaved changes and would show a \"Leave site?\" dialog. Navigation was blocked. Pass force: true to discard them, only if that input is yours or the user agreed to lose it."
        );
      }
    }
    if (force) {
      const frames = (await browser.webNavigation.getAllFrames({ tabId })) || [];
      await Promise.all(frames.map(f => agent(tabId, "dropUnloadGuard", {}, f.frameId).catch(() => {})));
    }
    const load = watchLoad(tabId, target);
    if (history) {
      const before = (await browser.tabs.get(tabId)).url;
      await (history === "back" ? browser.tabs.goBack(tabId) : browser.tabs.goForward(tabId)).catch(() => {});
      const res = await Promise.race([load, sleep(4000)]);
      if (!res?.ok && (await browser.tabs.get(tabId)).url === before) {
        throw new ToolError(`There is no page to go ${history} to`);
      }
    } else {
      await browser.tabs.update(tabId, { url: target }).catch(e => {
        throw new ToolError(`Cannot open ${target}: ${e.message}`);
      });
      const res = await load;
      if (res.dialog) {
        throw new ToolError(dialogMessage(res.dialog));
      }
      if (res.error && !ABORTED.test(res.error)) {
        throw new ToolError(`Could not load ${target}: ${res.error}`);
      }
      const broken = await priv.soft("loadError", tabId, {});
      if (broken) {
        throw new ToolError(`Could not load ${target}: ${broken.text || broken.code} (${broken.code})`);
      }
      if (res.error) {
        session.notes.push("The navigation was cancelled, which usually means that the URL started a download.");
      }
      if (res.slow) {
        session.notes.push("The page is still loading.");
      }
    }
    const tab = await browser.tabs.get(tabId);
    if (hostOf(tab.url) !== hostOf(target || "")) {
      // A redirect or history entry can land on a site that was never approved.
      await ensureAllowed(session, tab.url);
    }
    if (!isBlank(tab.url)) {
      indicate(tabId);
    }
    await addFrame(session, tabId, { label: history ? `Go ${history}` : `Open ${hostOf(target)}` });
    return [
      text(history ? `Went ${history} to ${tab.url}` : `Navigated to ${tab.url}`),
      text(`Tab Context:\n- Executed on tabId: ${tabId}\n- Tabs: ${await tabContext(session)}`),
    ];
  });
}

async function tabsContext(session, { createIfEmpty }) {
  if (!(await listTabs(session)).length) {
    if (!createIfEmpty) {
      return [text("This session has no tabs yet. Call tabs_context_mcp with createIfEmpty: true, or navigate with a url, to open one.")];
    }
    await createTab(session);
  }
  return [text(await tabContext(session))];
}

async function tabsCreate(session) {
  const tab = await createTab(session);
  return [text(`Created new tab. Tab ID: ${tab.id}`), text(await tabContext(session))];
}

async function tabsClose(session, { tabId }) {
  await requireTab(session, tabId);
  if (session.lent.has(tabId) && !(await priv.soft("canUnload", tabId, {}, true))) {
    throw new ToolError("This is the user's own tab and it has unsaved input, so it was not closed. Ask them first.");
  }
  await closeTabs([tabId]);
  removeTab(session, tabId);
  return [text(`Closed tab ${tabId}`), text(await tabContext(session))];
}

async function resize(session, { tabId, width, height }) {
  const tab = await requireTab(session, tabId);
  if (!(width > 0 && height > 0)) {
    throw new ToolError("width and height must be positive numbers");
  }
  await browser.windows.update(tab.windowId, { state: "normal" });
  await browser.windows.update(tab.windowId, { width: Math.round(width), height: Math.round(height) });
  await sleep(400);
  const win = await browser.windows.get(tab.windowId);
  const same = Math.abs(win.width - width) < 2 && Math.abs(win.height - height) < 2;
  return [text(
    `Resized the window to ${win.width}x${win.height}` + (same ? "" : ` (${width}x${height} was requested; Zen or the screen limits the size)`)
  )];
}

// ── Forms and files ─────────────────────────────────────────────────────────

async function formInput(session, { tabId, ref, value, action_summary: label }) {
  await open(session, tabId);
  if (!ref) {
    throw new ToolError("ref is required");
  }
  const out = await agent(tabId, "formInput", { ref, value }, frameOfRef(ref));
  await settle(tabId, 80);
  indicate(tabId);
  await addFrame(session, tabId, { label: label || "Fill in field" });
  return [text(`${out} (${ref})`)];
}

/** Drops files at a point. Runs in the page's world, or the page could not read them. */
async function drop(tabId, frameId, { x, y }, files) {
  const [res] = await browser.scripting.executeScript({
    target: { tabId, frameIds: [frameId] }, world: "MAIN", args: [x, y, files],
    func: (cx, cy, list) => {
      let el = document.elementFromPoint(cx, cy);
      while (el?.shadowRoot?.elementFromPoint(cx, cy) && el.shadowRoot.elementFromPoint(cx, cy) !== el) {
        el = el.shadowRoot.elementFromPoint(cx, cy);
      }
      if (!el) {
        return null;
      }
      const dataTransfer = new DataTransfer();
      for (const f of list) {
        const bytes = Uint8Array.from(atob(f.data), c => c.charCodeAt(0));
        dataTransfer.items.add(new File([bytes], f.name, { type: f.mimeType || "" }));
      }
      const init = { bubbles: true, cancelable: true, composed: true, dataTransfer, clientX: cx, clientY: cy };
      el.dispatchEvent(new DragEvent("dragenter", init));
      el.dispatchEvent(new DragEvent("dragover", init));
      return { handled: !el.dispatchEvent(new DragEvent("drop", init)) };
    },
  });
  if (!res?.result) {
    throw new ToolError("There is nothing to drop files on at that point");
  }
  const names = files.map(f => f.name).join(", ");
  return res.result.handled
    ? `Dropped ${names} on the page`
    : `Dropped ${names}, but the page did not appear to handle the drop`;
}

/** Used by file_upload and upload_image; the server supplies the file contents. */
async function upload(session, { tabId, ref, coordinate, files }) {
  await open(session, tabId);
  let out;
  if (ref === "ref_picker") {
    if (session.picker?.tabId !== tabId) {
      throw new ToolError("No page has asked for a file since the last click");
    }
    const res = await priv.call("setPickerFiles", tabId, { frameId: session.picker.frameId, files });
    if (res.missing) {
      throw new ToolError("The file input is gone. Click the upload button again.");
    }
    out = `Uploaded ${files.map(f => f.name).join(", ")}`;
  } else if (ref) {
    const frameId = frameOfRef(ref);
    const res = await agent(tabId, "setFiles", { ref, files }, frameId);
    out = res.drop ? await drop(tabId, frameId, res.drop, files) : res;
  } else if (coordinate) {
    const vp = await viewport(tabId);
    const at = toCss(vp, point(coordinate, "coordinate"));
    const p = await input.targetAt(tabId, at.x, at.y);
    const under = await agent(tabId, "at", { x: p.x, y: p.y }, p.frameId);
    out = under.kind === "file"
      ? await agent(tabId, "setFiles", { ref: under.ref, files }, p.frameId)
      : await drop(tabId, p.frameId, p, files);
  } else {
    throw new ToolError("Give a ref or a coordinate");
  }
  await settle(tabId);
  indicate(tabId);
  await addFrame(session, tabId, { label: "Upload file" });
  return [text(out)];
}

async function gif(session, { action, tabId, download: save, filename, options }) {
  const tab = await requireTab(session, tabId);
  await ensureAllowed(session, tab.url);
  const count = () => session.recording?.frames.length || 0;
  switch (action) {
    case "start_recording":
      session.recording = { active: true, frames: session.recording?.frames || [] };
      return [text(`Recording started${count() ? ` (continuing with ${count()} frames)` : ""}. Each action adds a frame.`)];
    case "stop_recording":
      if (!session.recording?.active) {
        throw new ToolError("No recording is in progress");
      }
      session.recording.active = false;
      return [text(`Recording stopped with ${count()} frame${count() === 1 ? "" : "s"}. Use export to create the GIF.`)];
    case "clear":
      session.recording = null;
      return [text("Recording cleared")];
    case "export": {
      if (!save) {
        throw new ToolError("Set download: true to export the GIF");
      }
      const out = await exportGif(session, { filename, options });
      const path = await download(out);
      return [text(`Exported ${out.frames} frames (${out.width}x${out.height}, ${Math.round(out.blob.size / 1024)} KB) to ${path}`)];
    }
    default:
      throw new ToolError(`Unknown action "${action}"`);
  }
}

const onTab = fn => (session, args) => serial(args.tabId, () => fn(session, args));

export const tools = {
  computer: onTab(computer),
  read_page: onTab(readPage),
  find: onTab(find),
  form_input: onTab(formInput),
  get_page_text: onTab(getPageText),
  javascript_tool: onTab(javascript),
  read_console_messages: onTab(readConsole),
  read_network_requests: onTab(readNetwork),
  resize_window: onTab(resize),
  upload: onTab(upload),
  gif_creator: onTab(gif),
  navigate,
  tabs_context_mcp: tabsContext,
  tabs_create_mcp: tabsCreate,
  tabs_close_mcp: tabsClose,
  ...browserTools,
};

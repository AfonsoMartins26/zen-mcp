/** Tools for Zen itself, beyond the pages: the user's tabs, spaces, bookmarks, history and so on. */
import { ToolError, hostOf, isBlank, redactUrl, sleep, text, timeout } from "./util.js";
import { RESET, capture, closeTabs, priv, withoutIndicator } from "./page.js";
import { confirm, ensureAllowed, ensureArea } from "./policy.js";
import { addTab, emulated, monitors, removeTab, requireTab, sessionOfTab } from "./sessions.js";
import { download } from "./gif.js";

const json = v => text(JSON.stringify(v, null, 1));
const s = n => (n === 1 ? "" : "s");

/** Privileged browser-wide call. The lite build has none. */
async function zen(method, args = {}) {
  if (!priv.ready) {
    throw new ToolError("This needs the full version of Zen MCP: the lite one cannot reach spaces, folders and other parts of Zen.");
  }
  try {
    return await browser.zenMcp.browser(method, args);
  } catch (e) {
    throw new ToolError(e.message);
  }
}

const required = (args, ...names) => {
  for (const n of names) {
    if (args[n] === undefined || args[n] === null || args[n] === "") {
      throw new ToolError(`${n} is required for action "${args.action}"`);
    }
  }
};

/** Runs the entry of `actions` that the call names. */
function choose(actions, args) {
  if (!Object.hasOwn(actions, args.action)) {
    throw new ToolError(`Unknown action "${args.action}". Use one of: ${Object.keys(actions).join(", ")}`);
  }
  return actions[args.action]();
}

const idsOf = ({ tabIds, tabId }) => {
  const ids = [...new Set([].concat(tabIds ?? tabId ?? []).map(Number))];
  if (!ids.length || !ids.every(Number.isInteger)) {
    throw new ToolError("Give the tabs in tabIds, e.g. [12, 15]");
  }
  return ids;
};

function webUrl(raw, what = "url") {
  let u;
  try {
    // "https://" in front of "/basket" would make a site called "basket".
    if (/^[/?#.]/.test(raw)) {
      throw new Error("only a path");
    }
    u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^[\w.-]+:\d/.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new ToolError(`${what} is not a valid address: ${raw}`);
  }
  if (!/^https?:$/.test(u.protocol)) {
    throw new ToolError(`${what} must be an http or https address`);
  }
  return u.href;
}

// ── The user's tabs ─────────────────────────────────────────────────────────

/** Everything in a window: from Zen itself, or a plain tab list in the lite build. */
async function state(windowId) {
  if (priv.ready) {
    return zen("state", { windowId });
  }
  const win = windowId ?? (await browser.windows.getLastFocused({ windowTypes: ["normal"] })).id;
  const tabs = await browser.tabs.query({ windowId: win });
  return {
    windowId: win, spaces: [], folders: [],
    tabs: tabs.map(t => ({
      tabId: t.id, title: t.title, url: t.url, space: null, folder: null, pinned: t.pinned, active: t.active,
      playing: t.audible, muted: t.mutedInfo?.muted, unloaded: t.discarded,
    })),
  };
}

const matches = (t, q) => !q || `${t.title} ${t.url}`.toLowerCase().includes(q.toLowerCase());

function outline(session, st, { query, space } = {}) {
  const line = (t, pad) => {
    const flags = ["active", "essential", "pinned", "playing", "muted", "unloaded", "glance"].filter(f => t[f]);
    if (t.split) {
      flags.push(`split ${t.split}`);
    }
    if (session.tabs.has(t.tabId)) {
      flags.push("in this session");
    }
    return `${pad}- [${t.tabId}] ${JSON.stringify((t.title || "").slice(0, 120))} ${redactUrl(t.url || "").slice(0, 300)}${flags.length ? ` (${flags.join(", ")})` : ""}`;
  };
  const out = [`Window ${st.windowId}`];
  const shown = st.tabs.filter(t => matches(t, query));
  const section = (title, tabs, folders = []) => {
    const body = [];
    const walk = (parent, pad) => {
      for (const f of folders.filter(x => x.parent === parent)) {
        const at = body.length;
        walk(f.id, `${pad}  `);
        const inside = tabs.filter(t => t.folder === f.id).map(t => line(t, `${pad}  `));
        if (inside.length || body.length > at || !query) {
          body.splice(at, 0, `${pad}- folder ${JSON.stringify(f.name)} (id ${f.id}${f.collapsed ? ", collapsed" : ""}${f.live ? ", live" : ""})`, ...inside);
        }
      }
    };
    walk(null, "");
    const known = new Set(folders.map(f => f.id));
    body.push(...tabs.filter(t => !known.has(t.folder)).map(t => line(t, "")));
    if (body.length || !query) {
      out.push(`\n${title}`, ...(body.length ? body : ["(empty)"]));
    }
  };
  if (!st.spaces.length) {
    section("Tabs", shown);
    return out.join("\n");
  }
  const essentials = shown.filter(t => t.essential);
  if (essentials.length && !space) {
    section("Essentials (in every space)", essentials);
  }
  for (const sp of st.spaces) {
    if (space && ![sp.id, sp.name.toLowerCase()].includes(space) && sp.name.toLowerCase() !== space.toLowerCase()) {
      continue;
    }
    const title = `Space ${JSON.stringify(sp.name)} (id ${sp.id}${sp.active ? ", active" : ""}${sp.locked ? ", locked" : ""})`;
    if (sp.locked) {
      out.push(`\n${title}`, "Its tabs are hidden until the user unlocks it.");
      continue;
    }
    section(title, shown.filter(t => t.space === sp.id && !t.essential), st.folders.filter(f => f.space === sp.id));
  }
  return out.join("\n");
}

/** Tabs that the user, not this session, would lose unsaved input from. */
async function unsaved(ids) {
  const out = [];
  for (const id of ids) {
    if (!(await priv.soft("canUnload", id, {}, true))) {
      out.push(id);
    }
  }
  return out;
}

async function visible(ids) {
  const st = await state((await browser.tabs.get(ids[0]).catch(() => null))?.windowId);
  const known = new Map(st.tabs.map(t => [t.tabId, t]));
  const missing = ids.filter(id => !known.has(id));
  if (missing.length) {
    throw new ToolError(`No tab with id ${missing.join(", ")} in that window. Use action "list" to see the tabs.`);
  }
  return ids.map(id => known.get(id));
}

async function zenTabs(session, args) {
  await ensureArea(session, "tabs");
  const each = async (fn, done) => {
    const ids = idsOf(args);
    await visible(ids);
    for (const id of ids) {
      await fn(id);
    }
    return [text(`${done} ${ids.length} tab${s(ids.length)}: ${ids.join(", ")}`)];
  };
  return choose({
    list: async () => [text(outline(session, await state(args.windowId), args))],
    activate: () => each(async id => {
      if (priv.ready) {
        await zen("activate", { tabId: id });
      } else {
        await browser.tabs.update(id, { active: true });
      }
    }, "Switched to"),
    use: async () => {
      const ids = idsOf(args);
      await visible(ids);
      for (const id of ids) {
        const owner = sessionOfTab(id);
        if (owner && owner !== session) {
          throw new ToolError(`Tab ${id} is being used by another Claude session`);
        }
        if (!session.tabs.has(id)) {
          session.lent.add(id);
        }
        addTab(session, id);
      }
      return [text(`This session can now use tab${s(ids.length)} ${ids.join(", ")} with the page tools. Zen still asks before the first action on each site. These are the user's own tabs: leave them as you found them, and give them back with action "release".`)];
    },
    release: async () => {
      const ids = idsOf(args).filter(id => session.tabs.has(id));
      ids.forEach(id => removeTab(session, id));
      return [text(`Released ${ids.length} tab${s(ids.length)}. They stay open.`)];
    },
    close: async () => {
      const ids = idsOf(args);
      const tabs = await visible(ids);
      const theirs = tabs.filter(t => !session.tabs.has(t.tabId));
      const risky = await unsaved(ids);
      if (risky.length && !args.force) {
        throw new ToolError(`Nothing was closed: tab${s(risky.length)} ${risky.join(", ")} may have unsaved input. Pass force: true only if the user agreed to lose it.`);
      }
      if (theirs.length >= 5) {
        await confirm(session, `Close ${theirs.length} of your tabs?`, theirs.map(t => t.title).slice(0, 8).join("\n") + (theirs.length > 8 ? `\n… and ${theirs.length - 8} more` : ""), "Close");
      }
      await closeTabs(ids);
      return [text(`Closed ${ids.length} tab${s(ids.length)}. zen_tabs with action "reopen" brings the last one back.`)];
    },
    reopen: async () => {
      const [last] = await browser.sessions.getRecentlyClosed({ maxResults: 1 });
      if (!last) {
        throw new ToolError("There is no recently closed tab");
      }
      const back = await browser.sessions.restore((last.tab || last.window).sessionId);
      const id = back.tab?.id;
      // Zen hands the tab back empty and only then fills it in.
      for (let i = 0; id && i < 20; i++) {
        const t = await browser.tabs.get(id).catch(() => null);
        if (!t || (t.status === "complete" && !isBlank(t.url))) {
          break;
        }
        await sleep(150);
      }
      const found = id && (await state(back.tab.windowId)).tabs.find(t => t.tabId === id);
      return [text(found ? `Reopened tab ${id}: ${JSON.stringify(found.title)}` : "Reopened the last closed tab or window")];
    },
    pin: () => each(id => browser.tabs.update(id, { pinned: true }), "Pinned"),
    unpin: () => each(id => browser.tabs.update(id, { pinned: false }), "Unpinned"),
    add_essential: async () => {
      await zen("essential", { tabIds: idsOf(args), on: true });
      return [text("Added to the Essentials")];
    },
    remove_essential: async () => {
      await zen("essential", { tabIds: idsOf(args), on: false });
      return [text("Removed from the Essentials; the tabs are now in the active space")];
    },
    mute: () => each(id => browser.tabs.update(id, { muted: true }), "Muted"),
    unmute: () => each(id => browser.tabs.update(id, { muted: false }), "Unmuted"),
    reload: () => each(id => browser.tabs.reload(id), "Reloaded"),
    duplicate: () => each(id => browser.tabs.duplicate(id, { active: false }), "Duplicated"),
    unload: async () => {
      const ids = idsOf(args);
      await visible(ids);
      if (!priv.ready) {
        await browser.tabs.discard(ids);
        return [text("Unloaded the tabs")];
      }
      const n = await zen("unload", { tabIds: ids });
      return [text(`Unloaded ${n} of ${ids.length} tab${s(ids.length)} from memory. They load again when opened.${n < ids.length ? " The tab in view and tabs already unloaded are left as they are." : ""}`)];
    },
    rename: async () => {
      const [id] = idsOf(args);
      const label = await zen("renameTab", { tabId: id, name: (args.name || "").trim() });
      return [text(args.name ? `Tab ${id} is now called ${JSON.stringify(label)}` : `Tab ${id} shows the page title again`)];
    },
    move: async () => {
      const ids = idsOf(args);
      await visible(ids);
      if (args.space || args.folder) {
        await zen("moveTabs", { tabIds: ids, space: args.space, folder: args.folder });
      } else if (args.windowId !== undefined || args.index !== undefined) {
        await browser.tabs.move(ids, { index: args.index ?? -1, ...(args.windowId !== undefined ? { windowId: args.windowId } : {}) });
      } else {
        throw new ToolError("Say where to: space, folder, windowId or index");
      }
      return [text(`Moved ${ids.length} tab${s(ids.length)}`)];
    },
  }, args);
}

// ── Spaces, folders, split view, Glance ─────────────────────────────────────

const where = ({ windowId }) => ({ windowId });

async function zenSpaces(session, args) {
  await ensureArea(session, "tabs");
  const { space, name, icon, colors, container, index } = args;
  return choose({
    list: async () => {
      const st = await state(args.windowId);
      const count = id => st.tabs.filter(t => t.space === id && !t.essential).length;
      return [json(st.spaces.map((x, i) => ({ index: i, ...x, tabs: x.locked ? "hidden" : count(x.id) })))];
    },
    create: async () => {
      required(args, "name");
      const id = await zen("spaceCreate", { ...where(args), name, icon, container });
      if (colors) {
        await zen("spaceUpdate", { ...where(args), space: id, colors });
      }
      return [text(`Created the space ${JSON.stringify(name)} (id ${id}). The user stays where they were.`)];
    },
    update: async () => {
      required(args, "space");
      if (name === undefined && icon === undefined && colors === undefined && container === undefined) {
        throw new ToolError("Say what to change: name, icon, colors or container");
      }
      await zen("spaceUpdate", { ...where(args), space, name, icon, colors, container });
      return [text("Updated the space")];
    },
    switch: async () => {
      required(args, "space");
      if (!(await zen("spaceSwitch", { ...where(args), space }))) {
        throw new ToolError("Zen did not switch to that space");
      }
      return [text(`Switched to the space ${JSON.stringify(space)}`)];
    },
    move: async () => {
      required(args, "space", "index");
      await zen("spaceMove", { ...where(args), space, index });
      return [text(`Moved the space to position ${index}`)];
    },
    unload: async () => {
      required(args, "space");
      const n = await zen("spaceUnload", { ...where(args), space });
      return [text(`Unloaded ${n} tab${s(n)} from memory`)];
    },
    delete: async () => {
      required(args, "space");
      const what = await zen("contents", { ...where(args), space });
      if (what.spaces < 2) {
        throw new ToolError("Zen needs at least one space");
      }
      await confirm(session, `Delete the space "${what.name}"?`, what.tabs ? `This also closes ${what.tabs === 1 ? "the tab in it" : `the ${what.tabs} tabs in it`}. The space cannot be recovered.` : "It is empty. The space cannot be recovered.", "Delete");
      if (!(await zen("spaceDelete", { ...where(args), space: what.id }))) {
        throw new ToolError("Zen did not delete the space");
      }
      return [text(`Deleted the space ${JSON.stringify(what.name)} and its ${what.tabs} tab${s(what.tabs)}`)];
    },
  }, args);
}

async function zenFolders(session, args) {
  await ensureArea(session, "tabs");
  const { folder, name, icon, space, parent } = args;
  const update = async (change, done) => {
    required(args, "folder");
    await zen("folderUpdate", { ...where(args), folder, ...change });
    return [text(done)];
  };
  return choose({
    list: async () => {
      const st = await state(args.windowId);
      return [json(st.folders.map(f => ({ ...f, tabs: st.tabs.filter(t => t.folder === f.id).map(t => t.tabId) })))];
    },
    create: async () => {
      required(args, "name");
      const id = await zen("folderCreate", { ...where(args), name, icon, space, parent, tabIds: args.tabIds });
      return [text(`Created the folder ${JSON.stringify(name)} (id ${id})`)];
    },
    add_tabs: async () => {
      required(args, "folder", "tabIds");
      await zen("moveTabs", { tabIds: idsOf(args), folder });
      return [text(`Moved ${idsOf(args).length} tab${s(idsOf(args).length)} into the folder`)];
    },
    remove_tabs: async () => {
      required(args, "tabIds");
      await zen("folderTakeOut", { tabIds: idsOf(args) });
      return [text("Took the tabs out of their folder. They stay pinned.")];
    },
    update: () => {
      if (name === undefined && icon === undefined) {
        throw new ToolError("Say what to change: name or icon");
      }
      return update({ name, icon }, "Updated the folder");
    },
    collapse: () => update({ collapsed: true }, "Collapsed the folder"),
    expand: () => update({ collapsed: false }, "Expanded the folder"),
    ungroup: async () => {
      required(args, "folder");
      if (!(await zen("folderDelete", { ...where(args), folder, keepTabs: true }))) {
        throw new ToolError("Zen did not remove the folder");
      }
      return [text("Removed the folder and kept its tabs")];
    },
    delete: async () => {
      required(args, "folder");
      const what = await zen("contents", { ...where(args), folder });
      if (what.tabs) {
        await confirm(session, `Delete the folder "${what.name}"?`, `This also closes ${what.tabs === 1 ? "the tab in it" : `the ${what.tabs} tabs in it`}.`, "Delete");
      }
      if (!(await zen("folderDelete", { ...where(args), folder: what.id }))) {
        throw new ToolError("Zen did not delete the folder");
      }
      return [text(`Deleted the folder ${JSON.stringify(what.name)} and its ${what.tabs} tab${s(what.tabs)}`)];
    },
  }, args);
}

async function zenSplit(session, args) {
  await ensureArea(session, "tabs");
  return choose({
    split: async () => {
      const layout = { grid: "grid", side_by_side: "vsep", stacked: "hsep" }[args.layout || "side_by_side"];
      if (!layout) {
        throw new ToolError("layout must be side_by_side, stacked or grid");
      }
      await zen("split", { tabIds: idsOf(args), layout });
      return [text(`Showing tabs ${idsOf(args).join(", ")} in split view`)];
    },
    unsplit: async () => {
      await zen("unsplit", { tabId: idsOf(args)[0] });
      return [text("Undid the split view. The tabs stay open.")];
    },
  }, args);
}

async function zenGlance(session, args) {
  await ensureArea(session, "tabs");
  return choose({
    open: async () => {
      required(args, "url");
      const url = webUrl(args.url);
      await ensureAllowed(session, url);
      const id = await zen("glance", { ...where(args), action: "open", url });
      addTab(session, id);
      return [text(`Opened ${url} in a Glance over the current tab. It is tab ${id} of this session.`)];
    },
    expand: async () => [text(`The Glance is now a normal tab: ${await zen("glance", { ...where(args), action: "expand" })}`)],
    close: async () => {
      await zen("glance", { ...where(args), action: "close" });
      return [text("Closed the Glance")];
    },
  }, args);
}

// ── Windows ─────────────────────────────────────────────────────────────────

async function zenWindows(session, args) {
  await ensureArea(session, "tabs");
  const { windowId } = args;
  const describe = async () => {
    const all = await browser.windows.getAll({ windowTypes: ["normal"] });
    const screens = await (priv.ready ? zen("screens") : null);
    return all.map(w => ({
      windowId: w.id, title: w.title, focused: w.focused, state: w.state, left: w.left, top: w.top, width: w.width, height: w.height,
      ...(screens ? { onMainScreen: screens.windows.find(x => x.windowId === w.id)?.main } : {}),
    }));
  };
  return choose({
    list: async () => [json(await describe())],
    open: async () => {
      const url = args.url ? webUrl(args.url) : undefined;
      if (url) {
        await ensureAllowed(session, url);
      }
      const w = await browser.windows.create(url ? { url } : {});
      return [text(`Opened window ${w.id}`)];
    },
    focus: async () => {
      required(args, "windowId");
      const w = await browser.windows.get(windowId);
      await browser.windows.update(windowId, { focused: true, ...(w.state === "minimized" ? { state: "normal" } : {}) });
      return [text(`Window ${windowId} is in front`)];
    },
    arrange: async () => {
      required(args, "windowId");
      const box = Object.fromEntries(["left", "top", "width", "height"].filter(k => args[k] !== undefined).map(k => [k, Math.round(args[k])]));
      if (args.main_screen) {
        const { main } = await zen("screens");
        const w = await browser.windows.get(windowId);
        Object.assign(box, {
          left: main.left, top: main.top, width: Math.min(box.width ?? w.width, main.width), height: Math.min(box.height ?? w.height, main.height),
        });
      }
      if (Object.keys(box).length) {
        await browser.windows.update(windowId, { state: "normal" });
        await browser.windows.update(windowId, box);
        await sleep(300);
      }
      if (args.state) {
        await browser.windows.update(windowId, { state: args.state });
        await sleep(300);
      }
      return [json((await describe()).find(w => w.windowId === windowId))];
    },
    close: async () => {
      required(args, "windowId");
      const all = await browser.windows.getAll({ windowTypes: ["normal"] });
      if (all.length < 2) {
        throw new ToolError("This is the only Zen window. Closing Zen is up to the user.");
      }
      const tabs = await browser.tabs.query({ windowId });
      await confirm(session, "Close this Zen window?", `"${all.find(w => w.id === windowId)?.title || ""}", with ${tabs.length} tab${s(tabs.length)}.`, "Close");
      await timeout(browser.windows.remove(windowId), 8000, "Zen is asking the user whether to leave a page with unsaved input");
      return [text(`Closed window ${windowId}`)];
    },
  }, args);
}

// ── Commands, media, settings, add-ons ──────────────────────────────────────

async function zenCommand(session, args) {
  await ensureArea(session, "tabs");
  return choose({
    list: async () => [text((await zen("commandList", where(args))).map(c => `${c.id} — ${c.label}${c.available ? "" : " (not available now)"}`).join("\n"))],
    run: async () => {
      required(args, "command");
      return [text(`Ran "${await zen("commandRun", { ...where(args), command: args.command })}"`)];
    },
  }, args);
}

async function zenMedia(session, args) {
  await ensureArea(session, "tabs");
  const control = async () => {
    const [tabId] = idsOf(args);
    if (args.action === "seek") {
      required(args, "position");
    }
    await zen("mediaControl", { tabId, action: args.action, position: args.position });
    return [text(`Sent "${args.action}" to tab ${tabId}`)];
  };
  return choose({
    list: async () => {
      const all = await zen("mediaList");
      return [all.length ? json(all) : text("No tab is playing media")];
    },
    play: control, pause: control, next: control, previous: control, seek: control, picture_in_picture: control,
  }, args);
}

async function zenSettings(session, args) {
  await ensureArea(session, "settings");
  const { name } = args;
  const show = x => `${x.name} = ${JSON.stringify(x.value)}${x.changed ? ` (default ${JSON.stringify(x.default)})` : ""}`;
  return choose({
    list: async () => {
      const all = await zen("settingsList", { query: args.query });
      return [text(all.map(show).join("\n") || "No setting matches")];
    },
    set: async () => {
      required(args, "name", "value");
      return [text(show(await zen("settingSet", { name, value: args.value })))];
    },
    reset: async () => {
      required(args, "name");
      return [text(show(await zen("settingSet", { name })))];
    },
  }, args);
}

async function zenAddons(session, args) {
  await ensureArea(session, "settings");
  const turn = async on => {
    required(args, "id");
    const a = (await zen("addonsList")).find(x => x.id === args.id);
    if (!a) {
      throw new ToolError(`No extension, theme or mod with id ${args.id}. Use action "list" to see them.`);
    }
    await confirm(
      session, `Turn ${on ? "on" : "off"} "${a.name}"?`,
      on ? "It will work again on every site it has access to." : "It stops working everywhere in Zen until you turn it back on.", on ? "Turn on" : "Turn off"
    );
    await zen("addonEnable", { id: args.id, on });
    return [text(`${on ? "Enabled" : "Disabled"} ${a.name}`)];
  };
  return choose({
    list: async () => [json(await zen("addonsList"))],
    enable: () => turn(true),
    disable: () => turn(false),
  }, args);
}

// ── Bookmarks, history, downloads ───────────────────────────────────────────

const showBookmark = b => ({
  id: b.id, title: b.title, ...(b.url ? { url: redactUrl(b.url) } : { folder: true }), ...(b.parentId ? { parentId: b.parentId } : {}),
});

async function bookmarks(session, args) {
  await ensureArea(session, "bookmarks");
  const { id, title, parentId } = args;
  const get = async x => {
    const [b] = await browser.bookmarks.get(x).catch(() => []);
    if (!b) {
      throw new ToolError(`No bookmark with id ${x}`);
    }
    return b;
  };
  return choose({
    search: async () => {
      required(args, "query");
      const all = await browser.bookmarks.search(args.query);
      return [json(all.filter(b => b.type !== "separator").slice(0, args.limit || 50).map(showBookmark))];
    },
    list: async () => [json((await browser.bookmarks.getChildren(id || "root________")).filter(b => b.type !== "separator").map(showBookmark))],
    create: async () => {
      required(args, "title");
      const b = await browser.bookmarks.create({ title, parentId, ...(args.url ? { url: webUrl(args.url) } : { type: "folder" }) });
      return [text(`Created ${args.url ? "bookmark" : "bookmark folder"} ${b.id}`)];
    },
    update: async () => {
      required(args, "id");
      await get(id);
      if (title !== undefined || args.url !== undefined) {
        await browser.bookmarks.update(id, { ...(title !== undefined ? { title } : {}), ...(args.url ? { url: webUrl(args.url) } : {}) });
      }
      if (parentId !== undefined || args.index !== undefined) {
        await browser.bookmarks.move(id, { ...(parentId ? { parentId } : {}), ...(args.index !== undefined ? { index: args.index } : {}) });
      }
      return [json(showBookmark(await get(id)))];
    },
    remove: async () => {
      required(args, "id");
      const b = await get(id);
      const count = n => (n.children || []).reduce((sum, c) => sum + (c.url ? 1 : count(c)), 0);
      const inside = b.url ? 0 : count((await browser.bookmarks.getSubTree(id))[0]);
      await confirm(session, `Delete the bookmark${b.url ? "" : " folder"} "${b.title}"?`, b.url ? hostOf(b.url) : `It has ${inside} bookmark${s(inside)}. It cannot be recovered.`, "Delete");
      await browser.bookmarks.removeTree(id);
      return [text(`Removed ${JSON.stringify(b.title)}`)];
    },
  }, args);
}

const when = (value, name) => {
  const t = new Date(value).getTime();
  if (Number.isNaN(t)) {
    throw new ToolError(`${name} is not a date like 2026-01-31`);
  }
  return t;
};

async function history(session, args) {
  await ensureArea(session, "history");
  return choose({
    search: async () => {
      const found = await browser.history.search({
        text: args.query || "", maxResults: Math.min(500, args.limit || 50),
        startTime: args.from ? when(args.from, "from") : 0, ...(args.to ? { endTime: when(args.to, "to") } : {}),
      });
      return [json(found.map(h => ({
        title: h.title || "", url: redactUrl(h.url).slice(0, 500), lastVisit: new Date(h.lastVisitTime).toISOString(), visits: h.visitCount,
      })))];
    },
    remove: async () => {
      required(args, "urls");
      const urls = [].concat(args.urls).map(String);
      await confirm(session, `Delete ${urls.length} page${s(urls.length)} from your history?`, `${urls.slice(0, 6).join("\n")}${urls.length > 6 ? `\n… and ${urls.length - 6} more` : ""}`, "Delete");
      for (const url of urls) {
        await browser.history.deleteUrl({ url });
      }
      return [text(`Removed ${urls.length} page${s(urls.length)} from the history`)];
    },
  }, args);
}

const RUNS = /\.(dmg|pkg|app|exe|msi|bat|cmd|ps1|sh|command|scr|jar|deb|rpm|appimage|xpi|js|vbs|scpt|workflow|terminal)$/i;

const showDownload = d => ({
  id: d.id, file: d.filename, url: redactUrl(d.url).slice(0, 300), state: d.paused ? "paused" : d.state, bytes: d.bytesReceived,
  ...(d.totalBytes > 0 ? { totalBytes: d.totalBytes } : {}), started: d.startTime, ...(d.error && !d.paused ? { error: d.error } : {}), exists: d.exists,
});

async function downloads(session, args) {
  await ensureArea(session, "downloads");
  const one = async () => {
    required(args, "id");
    const [d] = await browser.downloads.search({ id: args.id });
    if (!d) {
      throw new ToolError(`No download with id ${args.id}`);
    }
    return d;
  };
  const act = (method, done) => async () => {
    await one();
    await browser.downloads[method](args.id);
    return [text(done)];
  };
  return choose({
    list: async () => [json((await browser.downloads.search({
      orderBy: ["-startTime"], limit: Math.min(200, args.limit || 20), ...(args.query ? { query: [args.query] } : {}),
    })).map(showDownload))],
    start: async () => {
      required(args, "url");
      const url = webUrl(args.url);
      await ensureAllowed(session, url);
      const name = args.filename || decodeURIComponent(new URL(url).pathname.split("/").pop() || "");
      if (RUNS.test(name)) {
        await confirm(session, `Download "${name}"?`, `It comes from ${hostOf(url)} and is a file that can run on your computer.`, "Download");
      }
      const id = await browser.downloads.download({ url, saveAs: false, conflictAction: "uniquify", ...(args.filename ? { filename: args.filename } : {}) })
        .catch(e => {
          throw new ToolError(`Could not download ${url}: ${e.message}`);
        });
      let d;
      for (let i = 0; i < 50; i++) {
        [d] = await browser.downloads.search({ id });
        if (d?.state !== "in_progress") {
          break;
        }
        await sleep(200);
      }
      return [json(showDownload(d))];
    },
    pause: act("pause", "Paused the download"),
    resume: async () => {
      await one();
      // Zen's own promise only settles when the whole file has arrived.
      const whole = browser.downloads.resume(args.id);
      whole.catch(() => {}); // cancelling later on rejects it
      await Promise.race([whole, sleep(700)]);
      return [json(showDownload(await one()))];
    },
    cancel: act("cancel", "Cancelled the download"),
    show: act("show", "Showing the file in its folder"),
    forget: async () => {
      await one();
      await browser.downloads.erase({ id: args.id });
      return [text("Removed it from the list. The file stays on disk.")];
    },
  }, args);
}

// ── One page: export, emulate, wait, site data ──────────────────────────────

const pageTab = async (session, tabId) => {
  const tab = await requireTab(session, tabId);
  await ensureAllowed(session, tab.url);
  return tab;
};

const inPage = async (tabId, func, args = [], allFrames = false) =>
  (await browser.scripting.executeScript({ target: { tabId, ...(allFrames ? { allFrames: true } : {}) }, func, args, injectImmediately: true })).map(r => r.result);

const fileName = (wanted, title, ext) => {
  const base = (wanted || title || "page").replace(/\.(pdf|png|jpe?g|html?)$/i, "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/^[.\s]+/, "").trim().slice(0, 100);
  return `${base || "page"}.${ext}`;
};

const MAX_SHOT = 30000;

async function exportPage(session, { tabId, format = "pdf", filename, landscape, background, scale }) {
  const tab = await pageTab(session, tabId);
  let blob;
  let note = "";
  if (format === "pdf") {
    if (!priv.ready) {
      throw new ToolError("PDF export needs the full version of Zen MCP");
    }
    blob = new Blob([await withoutIndicator(tabId, () => priv.call("pdf", tabId, { landscape, background, scale })).catch(e => {
      throw new ToolError(`Zen could not print this page: ${e.message}`);
    })], { type: "application/pdf" });
  } else if (format === "png" || format === "jpeg") {
    const [size] = await inPage(tabId, () => {
      const d = document.documentElement;
      return { width: Math.max(d.scrollWidth, innerWidth), height: Math.max(d.scrollHeight, document.body?.scrollHeight || 0, innerHeight) };
    });
    const height = Math.min(size.height, MAX_SHOT);
    note = `, ${size.width}x${height}${height < size.height ? ` (cut: the page is ${size.height} pixels tall)` : ""}`;
    const shot = await capture(tabId, { rect: { x: 0, y: 0, width: size.width, height }, scale: scale || 1, format, quality: 90 });
    blob = await (await fetch(shot.url)).blob();
  } else if (format === "html") {
    const [html] = await withoutIndicator(tabId, () => inPage(tabId, () => {
      const type = document.doctype ? `<!doctype ${document.doctype.name}>\n` : "";
      return type + document.documentElement.outerHTML;
    }));
    blob = new Blob([html], { type: "text/html" });
  } else {
    throw new ToolError("format must be pdf, png, jpeg or html");
  }
  const path = await download({ blob, name: fileName(filename, tab.title, format === "jpeg" ? "jpg" : format) });
  return [text(`Saved the page as ${format.toUpperCase()} (${Math.max(1, Math.round(blob.size / 1024))} KB${note}) to ${path}`)];
}

const DEVICES = {
  iphone: { width: 393, height: 852, dpr: 3, user_agent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1" },
  android: { width: 412, height: 915, dpr: 2.625, user_agent: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36" },
  tablet: { width: 820, height: 1180, dpr: 2 },
};

async function emulate(session, args) {
  const { tabId } = args;
  await pageTab(session, tabId);
  if (!priv.ready) {
    throw new ToolError("Emulation needs the full version of Zen MCP");
  }
  if (args.reset) {
    await priv.call("emulate", tabId, RESET);
    emulated.delete(tabId);
    return [text("The tab is back to normal. Reload it if the page depends on what you had emulated.")];
  }
  if (args.device && !Object.hasOwn(DEVICES, args.device)) {
    throw new ToolError(`device must be one of ${Object.keys(DEVICES).join(", ")}`);
  }
  const a = { ...(DEVICES[args.device] || {}), ...args };
  if ((a.width === undefined) !== (a.height === undefined)) {
    throw new ToolError("Give both width and height");
  }
  for (const k of ["width", "height"]) {
    if (a[k] !== undefined && !(a[k] >= 100 && a[k] <= 8000)) {
      throw new ToolError(`${k} must be between 100 and 8000`);
    }
  }
  const change = {
    width: a.width && Math.round(a.width), height: a.height && Math.round(a.height), dpr: a.dpr, userAgent: a.user_agent, offline: a.offline,
    language: a.language, timezone: a.timezone, print: a.print_media,
    colorScheme: a.color_scheme && { light: "light", dark: "dark", auto: "none" }[a.color_scheme],
  };
  for (const k of Object.keys(change)) {
    if (change[k] === undefined) {
      delete change[k];
    }
  }
  if (!Object.keys(change).length) {
    throw new ToolError("Say what to emulate: device, width and height, color_scheme, user_agent, offline, language, timezone or print_media");
  }
  emulated.set(tabId, { ...emulated.get(tabId), ...change });
  await priv.call("emulate", tabId, change).catch(e => {
    throw new ToolError(e.message);
  });
  await sleep(250);
  const later = ["userAgent", "language", "timezone"].filter(k => k in change);
  return [text(`Emulating ${Object.entries(change).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(", ")}.${later.length ? " Reload the page for it to see the change." : ""} Use reset: true when you finish.`)];
}

async function waitFor(session, args) {
  const { tabId, text: wanted, text_gone: gone, selector, url, network_idle: idle } = args;
  await pageTab(session, tabId);
  if (!wanted && !gone && !selector && !url && !idle) {
    throw new ToolError("Say what to wait for: text, text_gone, selector, url or network_idle");
  }
  const limit = Math.min(60, Math.max(1, args.timeout || 15)) * 1000;
  const start = Date.now();
  let quiet = 0;
  let missing = [];
  while (Date.now() - start < limit) {
    missing = [];
    const tab = await requireTab(session, tabId);
    await ensureAllowed(session, tab.url);
    if (url && !tab.url.includes(url)) {
      missing.push(`the address to contain "${url}" (it is ${redactUrl(tab.url).slice(0, 200)})`);
    }
    if (wanted || gone || selector) {
      const frames = await inPage(tabId, (w, g, sel) => {
        const t = (document.body?.innerText || "").replace(/\s+/g, " ").toLowerCase();
        const has = v => t.includes(v.replace(/\s+/g, " ").toLowerCase());
        let found = null;
        try {
          found = sel ? [...document.querySelectorAll(sel)].some(e => e.checkVisibility()) : null;
        } catch {
          return { bad: true };
        }
        return { text: w ? has(w) : null, gone: g ? !has(g) : null, found };
      }, [wanted ?? null, gone ?? null, selector ?? null], true).catch(() => []);
      const all = frames.filter(Boolean);
      if (all.some(f => f.bad)) {
        throw new ToolError(`"${selector}" is not a valid CSS selector`);
      }
      if (wanted && !all.some(f => f.text)) {
        missing.push(`the text "${wanted}"`);
      }
      if (gone && !(all.length && all.every(f => f.gone))) {
        missing.push(`the text "${gone}" to go away`);
      }
      if (selector && !all.some(f => f.found)) {
        missing.push(`a visible element for "${selector}"`);
      }
    }
    if (idle) {
      const busy = tab.status === "loading" || [...(monitors.get(tabId)?.requests.values() || [])].some(r => r.status === "pending");
      quiet = busy ? 0 : quiet || Date.now();
      if (!quiet || Date.now() - quiet < 500) {
        missing.push("the network to go quiet");
      }
    }
    if (!missing.length) {
      return [text(`Ready after ${((Date.now() - start) / 1000).toFixed(1)}s`)];
    }
    await sleep(150);
  }
  throw new ToolError(`Waited ${limit / 1000}s, but the page still lacks ${missing.join(" and ")}`);
}

async function siteData(session, args) {
  const tab = await pageTab(session, args.tabId);
  const { hostname, port } = new URL(tab.url);
  if (!hostname) {
    throw new ToolError("This page has no site data");
  }
  // Cookies know nothing of ports, so two local projects share theirs.
  const shared = !!port;
  return choose({
    list: async () => {
      const cookies = await browser.cookies.getAll({ url: tab.url, storeId: tab.cookieStoreId, firstPartyDomain: null, partitionKey: {} });
      const [storage] = await inPage(args.tabId, async () => {
        const keys = get => {
          try {
            return Object.entries({ ...get() }).map(([k, v]) => ({ key: k, bytes: v.length }));
          } catch {
            return [];
          }
        };
        return {
          localStorage: keys(() => localStorage), sessionStorage: keys(() => sessionStorage),
          databases: ((await indexedDB.databases?.().catch(() => [])) || []).map(d => d.name),
          serviceWorkers: ((await navigator.serviceWorker?.getRegistrations().catch(() => [])) || []).map(r => r.scope),
        };
      });
      return [
        json({ site: hostname, cookies: cookies.map(c => ({ name: c.name, domain: c.domain, httpOnly: c.httpOnly, secure: c.secure, sameSite: c.sameSite, expires: c.expirationDate ? new Date(c.expirationDate * 1000).toISOString() : "session" })), ...storage }),
        text("Values are never shown."),
      ];
    },
    clear: async () => {
      await confirm(session, `Delete the data of ${hostname}?`, "This deletes the site's cookies and storage. You will be signed out, and lose anything it keeps only in this browser." + (shared ? ` Careful: all ports of ${hostname} share their cookies, so those of your other projects at that address go too.` : ""), "Delete");
      // The open page keeps its own copy of the storage, which would come back.
      await inPage(args.tabId, async () => {
        try {
          localStorage.clear();
          sessionStorage.clear();
          for (const { name } of (await indexedDB.databases?.()) || []) {
            indexedDB.deleteDatabase(name);
          }
        } catch {}
      }).catch(() => {});
      await browser.browsingData.remove({ hostnames: [hostname] }, { cookies: true, localStorage: true, indexedDB: true, serviceWorkers: true });
      return [text(`Cleared the cookies and storage of ${hostname}${shared ? ", with the cookies of its other ports, which cannot be told apart" : ""}. Reload the page to see it signed out.`)];
    },
  }, args);
}

export const browserTools = {
  zen_tabs: zenTabs,
  zen_spaces: zenSpaces,
  zen_folders: zenFolders,
  zen_split_view: zenSplit,
  zen_glance: zenGlance,
  zen_windows: zenWindows,
  zen_command: zenCommand,
  zen_media: zenMedia,
  zen_settings: zenSettings,
  zen_addons: zenAddons,
  bookmarks,
  history,
  downloads,
  export_page: exportPage,
  emulate,
  wait_for: waitFor,
  site_data: siteData,
};

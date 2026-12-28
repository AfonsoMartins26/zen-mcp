/** Tests of the tools that reach beyond the pages: tabs, spaces, bookmarks, history and so on. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { until } from "./harness.mjs";

/** The drawing instructions of a PDF, as text. */
function drawing(pdf) {
  return [...pdf.toString("latin1").matchAll(/stream\r?\n/g)].map(m => {
    try {
      return zlib.inflateSync(pdf.subarray(m.index + m[0].length), { finishFlush: zlib.constants.Z_SYNC_FLUSH }).toString("latin1");
    } catch {
      return "";
    }
  }).join("\n");
}

export function zenTests({ test, zen, base, other, answer, client, tab, go, js, lite }) {
  const full = { trusted: true };
  const call = (name, args) => client().call(name, args);
  const raw = (name, args) => client().raw(name, args);
  const json = async (name, args) => JSON.parse((await call(name, args)).text);
  /** Calls a tool and answers the window it opens. Returns the tool's reply and what the window said. */
  const answering = async (label, name, args) => {
    const reply = raw(name, args);
    const said = await answer(label);
    return { ...(await reply), said };
  };
  /** A tab that the user opened, not the session. */
  const userTab = async path => {
    const { context } = await zen.bidi.send("browsingContext.create", { type: "tab", background: true });
    await zen.bidi.send("browsingContext.navigate", { context, url: base + path, wait: "complete" });
    return context;
  };
  /** Runs code in Zen's own window. */
  const chrome = async code => {
    const { contexts } = await zen.bidi.send("browsingContext.getTree", { "moz:scope": "chrome" });
    const win = contexts.find(x => x.url.includes("browser.xhtml"));
    return zen.bidi.eval(win.context, code);
  };
  const list = async (more = {}) => (await call("zen_tabs", { action: "list", ...more })).text;
  const idOf = async title => {
    const m = await until(async () => new RegExp(`\\[(\\d+)\\] "${title}"`).exec(await list()), `tab ${title}`, 5000);
    return Number(m[1]);
  };

  test("the user's tabs need a permission of their own, and can be refused", async () => {
    await go("/"); // so that only the user's tabs show the article
    await userTab("/article");
    const no = await answering("Deny", "zen_tabs", { action: "list" });
    assert.ok(no.error);
    assert.match(no.text, /declined to give this session access to their tabs/);
    assert.match(no.said, /your tabs, spaces/);
    const yes = await answering("Allow for this session", "zen_tabs", { action: "list" });
    assert.ok(!yes.error, yes.text);
    assert.match(yes.text, /"Artigo" http/);
    assert.match(yes.text, /in this session/);
  });

  test("zen_tabs: lend a tab, act on it, give it back", async () => {
    const id = await idOf("Artigo");
    assert.match((await raw("get_page_text", { tabId: id })).text, /not in this session/);
    await call("zen_tabs", { action: "use", tabIds: [id] });
    assert.match((await call("get_page_text", { tabId: id })).text, /mangas/);
    await call("zen_tabs", { action: "release", tabIds: [id] });
    assert.match((await raw("get_page_text", { tabId: id })).text, /not in this session/);
  });

  test("zen_tabs: pin, mute, reload, duplicate, filter, close, reopen", async () => {
    const id = await idOf("Artigo");
    await call("zen_tabs", { action: "pin", tabIds: [id] });
    assert.match(await list(), new RegExp(`\\[${id}\\][^\\n]*pinned`));
    await call("zen_tabs", { action: "unpin", tabIds: [id] });
    await call("zen_tabs", { action: "mute", tabIds: [id] });
    assert.match(await list(), new RegExp(`\\[${id}\\][^\\n]*muted`));
    await call("zen_tabs", { action: "unmute", tabIds: [id] });
    await call("zen_tabs", { action: "reload", tabIds: [id] });
    const count = async () => (await list({ query: "artigo" })).match(/^\s*- \[/gm).length;
    const before = await count();
    await call("zen_tabs", { action: "duplicate", tabIds: [id] });
    await until(async () => (await count()) === before + 1, "duplicate", 5000);
    const copy = Math.max(...[...(await list({ query: "artigo" })).matchAll(/\[(\d+)\]/g)].map(m => Number(m[1])));
    await call("zen_tabs", { action: "close", tabIds: [copy] });
    assert.equal(await count(), before);
    assert.match((await call("zen_tabs", { action: "reopen" })).text, /Reopened tab \d+: "Artigo"/);
    assert.equal(await count(), before + 1);
    assert.match(await list({ query: "nada disto" }), /^Window \d+$/);
    assert.ok((await raw("zen_tabs", { action: "close", tabIds: [987654] })).error);
    assert.match((await raw("zen_tabs", { action: "dance" })).text, /Unknown action/);
  });

  test("zen_tabs: closing many of the user's tabs asks first", async () => {
    for (let i = 0; i < 5; i++) {
      await userTab("/old");
    }
    const all = [...(await list({ query: "artigo" })).matchAll(/\[(\d+)\]/g)].map(m => Number(m[1])).slice(-5);
    const no = await answering("Cancel", "zen_tabs", { action: "close", tabIds: all });
    assert.match(no.text, /did not confirm/);
    assert.match(no.said, /Close 5 of your tabs/);
    const yes = await answering("Close", "zen_tabs", { action: "close", tabIds: all });
    assert.match(yes.text, /Closed 5 tabs/);
  });

  test("zen_tabs: tabs with unsaved input are not closed by accident", async () => {
    const ctx = await userTab("/unload");
    const id = await idOf("Por guardar");
    await zen.bidi.send("input.performActions", { context: ctx, actions: [{ type: "key", id: "k", actions: [{ type: "keyDown", value: "a" }, { type: "keyUp", value: "a" }] }] });
    const r = await raw("zen_tabs", { action: "close", tabIds: [id] });
    assert.match(r.text, /unsaved input/);
    await call("zen_tabs", { action: "use", tabIds: [id] });
    assert.match((await raw("tabs_close_mcp", { tabId: id })).text, /user's own tab and it has unsaved input/);
    await call("zen_tabs", { action: "close", tabIds: [id], force: true });
    // The session's own tabs close without a word, whatever is typed in them.
    const mine = Number(/tabId: (\d+)/.exec((await call("navigate", { url: `${base}/unload`, newTab: true })).text)[1]);
    await call("computer", { action: "left_click", tabId: mine, ref: (await call("read_page", { tabId: mine })).text.match(/textbox.*\[(ref_\w+)\]/)[1] });
    await call("computer", { action: "type", tabId: mine, text: "rascunho" });
    const t = Date.now();
    await call("tabs_close_mcp", { tabId: mine });
    assert.ok(Date.now() - t < 3000);
    assert.doesNotMatch(await list(), /Por guardar/);
  }, full);

  test("zen_tabs: essentials, rename, unload", async () => {
    const id = await idOf("Artigo");
    await call("zen_tabs", { action: "add_essential", tabIds: [id] });
    assert.match(await list(), new RegExp(`Essentials[^]*\\[${id}\\][^\\n]*essential`));
    await call("zen_tabs", { action: "remove_essential", tabIds: [id] });
    assert.doesNotMatch(await list(), /Essentials/);
    await call("zen_tabs", { action: "rename", tabIds: [id], name: "Fruta" });
    assert.match(await list(), new RegExp(`\\[${id}\\] "Fruta"`));
    await call("zen_tabs", { action: "rename", tabIds: [id], name: "" });
    assert.match(await list(), new RegExp(`\\[${id}\\] "Artigo"`));
    await userTab("/inner");
    const idle = await idOf("dentro");
    assert.match((await call("zen_tabs", { action: "unload", tabIds: [idle] })).text, /Unloaded 1 of 1/);
    await until(async () => new RegExp(`\\[${idle}\\][^\\n]*unloaded`).test(await list()), "unloaded tab", 5000);
    await call("zen_tabs", { action: "close", tabIds: [idle] });
    await call("zen_tabs", { action: "activate", tabIds: [id] });
    await until(async () => new RegExp(`\\[${id}\\][^\\n]*active`).test(await list()), "active tab", 5000);
    assert.match((await call("zen_tabs", { action: "unload", tabIds: [id] })).text, /Unloaded 0 of 1[^]*tab in view/);
  }, full);

  test("zen_spaces: create, theme, move tabs, switch, reorder, delete", async () => {
    const start = await json("zen_spaces", { action: "list" });
    const made = await call("zen_spaces", { action: "create", name: "Testes", icon: "rocket", colors: ["#f76f53"] });
    const id = /id ([^)]+)\)/.exec(made.text)[1];
    const get = async () => (await json("zen_spaces", { action: "list" })).find(x => x.id === id);
    let s = await get();
    assert.deepEqual([s.name, s.icon, s.active, s.colors[0]], ["Testes", "rocket", false, "#f76f53"]);
    await call("zen_spaces", { action: "update", space: "testes", name: "Provas", icon: "🍋" });
    s = await get();
    assert.deepEqual([s.name, s.icon], ["Provas", "🍋"]);
    const t = await idOf("Artigo");
    await call("zen_tabs", { action: "move", tabIds: [t], space: "Provas" });
    assert.match(await list({ space: "Provas" }), new RegExp(`Space "Provas"[^]*\\[${t}\\]`));
    await call("zen_spaces", { action: "switch", space: id });
    assert.equal((await get()).active, true);
    await call("zen_spaces", { action: "move", space: id, index: 0 });
    assert.equal((await get()).index, 0);
    await call("zen_spaces", { action: "switch", space: start[0].id });
    assert.match((await raw("zen_spaces", { action: "switch", space: "Marte" })).text, /No space "Marte"/);
    assert.match((await answering("Cancel", "zen_spaces", { action: "delete", space: "Provas" })).text, /nothing was changed/);
    const gone = await answering("Delete", "zen_spaces", { action: "delete", space: "Provas" });
    assert.match(gone.said, /Delete the space "Provas"[^]*closes the tab in it/);
    assert.match(gone.text, /Deleted the space "Provas"/);
    assert.equal((await json("zen_spaces", { action: "list" })).length, start.length);
    assert.match((await raw("zen_spaces", { action: "delete", space: start[0].id })).text, /at least one space/);
  }, full);

  test("locked spaces stay hidden and closed", async () => {
    await userTab("/article");
    const t = await idOf("Artigo");
    await call("zen_spaces", { action: "create", name: "Cofre" });
    await call("zen_tabs", { action: "move", tabIds: [t], space: "Cofre" });
    await call("zen_tabs", { action: "use", tabIds: [t] });
    await chrome("{ const s = gZenWorkspaces.getWorkspaces().find(x => x.name === 'Cofre'); s.locked = true; gZenWorkspaces.saveWorkspace(s); 1 }");
    if (!(await chrome("gZenWorkspaces.isSpaceLocked(gZenWorkspaces.getWorkspaces().find(x => x.name === 'Cofre').uuid)"))) {
      throw new Error("this machine cannot lock spaces, so the test proves nothing");
    }
    const all = await list();
    assert.match(all, /Space "Cofre"[^\n]*locked[^]*hidden until the user unlocks/);
    assert.doesNotMatch(all, new RegExp(`\\[${t}\\]`));
    for (const [name, args] of [
      ["zen_tabs", { action: "activate", tabIds: [t] }], ["zen_tabs", { action: "use", tabIds: [t] }], ["zen_tabs", { action: "add_essential", tabIds: [t] }],
      ["zen_tabs", { action: "rename", tabIds: [t], name: "x" }], ["zen_tabs", { action: "unload", tabIds: [t] }], ["zen_tabs", { action: "close", tabIds: [t] }],
      ["zen_spaces", { action: "switch", space: "Cofre" }], ["zen_spaces", { action: "delete", space: "Cofre" }], ["zen_spaces", { action: "update", space: "Cofre", name: "x" }],
      ["zen_folders", { action: "create", name: "x", space: "Cofre" }],
      ["get_page_text", { tabId: t }], ["computer", { action: "screenshot", tabId: t }], ["read_console_messages", { tabId: t }], ["read_network_requests", { tabId: t }],
      ["javascript_tool", { action: "javascript_exec", text: "1", tabId: t }], ["export_page", { tabId: t, format: "html" }], ["wait_for", { tabId: t, text: "mangas" }],
      ["site_data", { action: "list", tabId: t }], ["emulate", { tabId: t, color_scheme: "dark" }], ["navigate", { url: base, tabId: t }], ["gif_creator", { action: "start_recording", tabId: t }],
    ]) {
      const r = await raw(name, args);
      assert.ok(r.error, `${name} ${JSON.stringify(args)} got through: ${r.text.slice(0, 200)}`);
      assert.doesNotMatch(r.text, /mangas são/);
    }
    assert.doesNotMatch((await call("tabs_context_mcp")).text, /Artigo/);
    await chrome("{ const s = gZenWorkspaces.getWorkspaces().find(x => x.name === 'Cofre'); s.locked = false; gZenWorkspaces.saveWorkspace(s); 1 }");
    await answering("Delete", "zen_spaces", { action: "delete", space: "Cofre" });
  }, full);

  test("private windows are out of reach", async () => {
    await chrome("OpenBrowserWindow({ private: true }); 1");
    await until(() => chrome("[...Services.wm.getEnumerator('navigator:browser')].some(w => PrivateBrowsingUtils.isWindowPrivate(w) && w.gBrowserInit?.delayedStartupFinished)"), "private window");
    const wins = await json("zen_windows", { action: "list" });
    assert.equal(wins.length, 1);
    assert.match(await list(), /"/);
    await chrome("[...Services.wm.getEnumerator('navigator:browser')].filter(w => PrivateBrowsingUtils.isWindowPrivate(w)).forEach(w => w.close()); 1");
  }, full);

  test("zen_folders: create, nest, edit, take out, ungroup, delete", async () => {
    await userTab("/article");
    await userTab("/inner");
    const [a, b] = [await idOf("Artigo"), await idOf("dentro")];
    const id = /id ([^)]+)\)/.exec((await call("zen_folders", { action: "create", name: "Leituras", tabIds: [a], icon: "book" })).text)[1];
    const get = async x => (await json("zen_folders", { action: "list" })).find(f => f.id === x);
    assert.deepEqual((await get(id)).tabs, [a]);
    await call("zen_folders", { action: "add_tabs", folder: "Leituras", tabIds: [b] });
    assert.deepEqual((await get(id)).tabs.sort(), [a, b].sort());
    const sub = /id ([^)]+)\)/.exec((await call("zen_folders", { action: "create", name: "Dentro", parent: id })).text)[1];
    assert.equal((await get(sub)).parent, id);
    await call("zen_folders", { action: "update", folder: id, name: "Livros", icon: "🍋" });
    assert.equal((await get(id)).name, "Livros");
    const drawn = `(async () => { const i = new Image(); i.src = document.getElementById(${JSON.stringify(id)}).icon.querySelector("svg .icon image").getAttribute("href"); await i.decode(); return i.src; })()`;
    assert.match(decodeURIComponent(await chrome(drawn)), /^data:image\/svg.*🍋/);
    assert.match((await raw("zen_folders", { action: "update", folder: id, icon: "<b>" })).text, /icon must be an emoji/);
    await call("zen_folders", { action: "collapse", folder: id });
    assert.equal((await get(id)).collapsed, true);
    await call("zen_folders", { action: "expand", folder: id });
    assert.match(await list(), new RegExp(`folder "Livros"[^]*\\n  - \\[${a}\\]`));
    await call("zen_folders", { action: "remove_tabs", tabIds: [b] });
    assert.deepEqual((await get(id)).tabs, [a]);
    await call("zen_folders", { action: "delete", folder: sub });
    assert.equal(await get(sub), undefined);
    await call("zen_folders", { action: "ungroup", folder: id });
    assert.equal(await get(id), undefined);
    assert.match(await list(), new RegExp(`\\[${a}\\]`));
    const last = /id ([^)]+)\)/.exec((await call("zen_folders", { action: "create", name: "Fim", tabIds: [a, b] })).text)[1];
    const gone = await answering("Delete", "zen_folders", { action: "delete", folder: last });
    assert.match(gone.said, /the 2 tabs in it/);
    assert.equal(await get(last), undefined);
    assert.doesNotMatch(await list(), new RegExp(`\\[(${a}|${b})\\]`));
  }, full);

  test("zen_split_view and zen_glance", async () => {
    await userTab("/article");
    await userTab("/inner");
    const ids = [await idOf("Artigo"), await idOf("dentro")];
    await call("zen_split_view", { action: "split", tabIds: ids });
    assert.equal((await list()).match(/split 1/g).length, 2);
    await call("zen_split_view", { action: "unsplit", tabIds: [ids[0]] });
    assert.doesNotMatch(await list(), /split 1/);
    assert.match((await raw("zen_split_view", { action: "split", tabIds: [ids[0]] })).text, /2 to 4/);
    const g = await call("zen_glance", { action: "open", url: `${base}/article` });
    const id = Number(/tab (\d+)/.exec(g.text)[1]);
    await call("wait_for", { tabId: id, text: "mangas" });
    assert.match(await list(), new RegExp(`\\[${id}\\][^\\n]*glance`));
    await call("zen_glance", { action: "close" });
    await until(async () => !new RegExp(`\\[${id}\\]`).test(await list()), "closed glance", 5000);
    assert.ok((await raw("zen_glance", { action: "open", url: "file:///etc/hosts" })).error);
    await call("zen_tabs", { action: "close", tabIds: ids });
  }, full);

  test("zen_windows: open, arrange, main screen, close", async () => {
    const id = Number(/window (\d+)/.exec((await call("zen_windows", { action: "open", url: `${base}/article` })).text)[1]);
    assert.equal((await json("zen_windows", { action: "list" })).length, 2);
    const w = await json("zen_windows", { action: "arrange", windowId: id, width: 900, height: 700 });
    assert.deepEqual([w.width, w.height], [900, 700]);
    if (!lite) {
      assert.equal((await json("zen_windows", { action: "arrange", windowId: id, main_screen: true })).onMainScreen, true);
    }
    await call("zen_windows", { action: "focus", windowId: id });
    const gone = await answering("Close", "zen_windows", { action: "close", windowId: id });
    assert.match(gone.text, /Closed window/, gone.text);
    const [left] = await until(async () => {
      const all = await json("zen_windows", { action: "list" });
      return all.length === 1 && all;
    }, "closed window", 5000);
    assert.match((await raw("zen_windows", { action: "close", windowId: left.windowId })).text, /only Zen window/);
  });

  test("zen_command runs what the palette offers", async () => {
    const all = (await call("zen_command", { action: "list" })).text;
    assert.match(all, /toggle-compact-mode — \S/);
    const right = () => chrome("Services.prefs.getBoolPref('zen.tabs.vertical.right-side')");
    const before = await right();
    await call("zen_command", { action: "run", command: "toggle-tabs-on-right" });
    await until(async () => (await right()) !== before, "tabs on the other side", 5000);
    await call("zen_command", { action: "run", command: "toggle-tabs-on-right" });
    assert.match((await raw("zen_command", { action: "run", command: "format-disk" })).text, /Unknown command/);
  }, full);

  test("zen_settings: only looks and behaviour, with the right type", async () => {
    const first = await answering("Always allow", "zen_settings", { action: "list", query: "compact" });
    assert.match(first.text, /zen\.view\.compact\.hide-toolbar = false/);
    await call("zen_settings", { action: "set", name: "zen.view.compact.hide-toolbar", value: true });
    assert.equal(await chrome("Services.prefs.getBoolPref('zen.view.compact.hide-toolbar')"), true);
    assert.match((await call("zen_settings", { action: "reset", name: "zen.view.compact.hide-toolbar" })).text, /= false$/);
    assert.match((await raw("zen_settings", { action: "set", name: "zen.view.compact.hide-toolbar", value: "sim" })).text, /takes a boolean/);
    for (const name of ["zen.spaces.lock.enabled", "xpinstall.signatures.required", "zen.share.base-url", "zen.injections.match-urls", "privacy.trackingprotection.enabled", "zen.library.media.folders"]) {
      assert.match((await raw("zen_settings", { action: "set", name, value: "x" })).text, /not a setting that Claude may change/, name);
    }
  }, full);

  test("zen_addons: lists, and asks before switching anything", async () => {
    const all = await json("zen_addons", { action: "list" });
    const me = all.find(a => a.id === "zen-mcp@zen-mcp.local");
    assert.ok(me.enabled);
    const r = await answering("Turn off", "zen_addons", { action: "disable", id: me.id });
    assert.match(r.text, /cannot switch itself/);
    assert.ok((await raw("zen_addons", { action: "disable", id: "nada" })).error);
    const dir = path.join(zen.dir, "addon");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ manifest_version: 2, name: "Cobaia", version: "1", browser_specific_settings: { gecko: { id: "cobaia@test" } } }));
    await zen.bidi.send("webExtension.install", { extensionData: { type: "path", path: dir } });
    const on = async () => (await json("zen_addons", { action: "list" })).find(a => a.id === "cobaia@test").enabled;
    assert.equal(await on(), true);
    assert.match((await answering("Cancel", "zen_addons", { action: "disable", id: "cobaia@test" })).said, /Turn off "Cobaia"/);
    assert.equal(await on(), true);
    await answering("Turn off", "zen_addons", { action: "disable", id: "cobaia@test" });
    assert.equal(await on(), false);
    await answering("Turn on", "zen_addons", { action: "enable", id: "cobaia@test" });
    assert.equal(await on(), true);
  }, full);

  test("bookmarks: create, search, move, edit, remove", async () => {
    const first = await answering("Allow for this session", "bookmarks", { action: "create", title: "Pasta de teste" });
    const folder = /bookmark folder (\S+)/.exec(first.text)[1];
    const id = /bookmark (\S+)/.exec((await call("bookmarks", { action: "create", title: "Fruta", url: `${base}/article?token=segredo123`, parentId: folder })).text)[1];
    const found = await json("bookmarks", { action: "search", query: "Fruta" });
    assert.equal(found[0].id, id);
    assert.match(found[0].url, /token=REDACTED/);
    assert.equal((await json("bookmarks", { action: "update", id, title: "Mangas", url: "exemplo.pt" })).url, "https://exemplo.pt/");
    assert.equal((await json("bookmarks", { action: "list", id: folder }))[0].title, "Mangas");
    assert.ok((await raw("bookmarks", { action: "create", title: "x", url: "javascript:alert(1)" })).error);
    assert.match((await raw("bookmarks", { action: "create", title: "x", url: "/basket" })).text, /not a valid address/);
    const gone = await answering("Delete", "bookmarks", { action: "remove", id: folder });
    assert.match(gone.said, /bookmark folder "Pasta de teste"[^]*It has 1 bookmark\./);
    assert.deepEqual(await json("bookmarks", { action: "search", query: "Mangas" }), []);
  });

  test("history: search and remove", async () => {
    await go("/article?q=historia");
    const first = await answering("Allow for this session", "history", { action: "search", query: "historia" });
    assert.ok(!first.error, first.text);
    // Zen takes a moment to write the visit down.
    const [h] = await until(async () => {
      const found = await json("history", { action: "search", query: "historia" });
      return found.length && found;
    }, "the visit to be recorded", 8000);
    assert.match(h.url, /q=historia/);
    assert.match((await answering("Cancel", "history", { action: "remove", urls: [h.url] })).text, /did not confirm/);
    await answering("Delete", "history", { action: "remove", urls: [h.url] });
    assert.deepEqual(await json("history", { action: "search", query: "historia" }), []);
    assert.ok((await raw("history", { action: "search", from: "ontem" })).error);
  });

  test("downloads: start, list, forget, and a warning for programs", async () => {
    const first = await answering("Allow for this session", "downloads", { action: "start", url: `${base}/api/data`, filename: "dados.json" });
    const d = JSON.parse(first.text);
    assert.equal(d.state, "complete");
    assert.equal(fs.readFileSync(d.file, "utf8"), '{"ok":true}');
    assert.equal((await json("downloads", { action: "list" }))[0].id, d.id);
    await call("downloads", { action: "forget", id: d.id });
    assert.ok(fs.existsSync(d.file));
    assert.ok((await raw("downloads", { action: "show", id: d.id })).error);
    const no = await answering("Cancel", "downloads", { action: "start", url: `${base}/api/data`, filename: "instala.dmg" });
    assert.match(no.said, /can run on your computer/);
    assert.ok(no.error);
    assert.ok((await raw("downloads", { action: "start", url: `${base}/api/data`, filename: "../../fora.json" })).error);
  });

  test("downloads: pause, resume without waiting for the end, cancel", async () => {
    const d = await json("downloads", { action: "start", url: `${base}/slow.bin`, filename: "lento.bin" });
    const now = async () => (await json("downloads", { action: "list", query: "lento" }))[0];
    assert.equal(d.state, "in_progress");
    await call("downloads", { action: "pause", id: d.id });
    const paused = await now();
    assert.deepEqual([paused.state, paused.error], ["paused", undefined]);
    const t = Date.now();
    assert.equal((await json("downloads", { action: "resume", id: d.id })).state, "in_progress");
    assert.ok(Date.now() - t < 3000);
    await until(async () => (await now()).bytes > paused.bytes, "more bytes", 5000);
    await call("downloads", { action: "cancel", id: d.id });
    assert.equal((await now()).state, "interrupted");
  });

  test("export_page: PDF, full-page image and HTML", async () => {
    await go("/");
    await call("computer", { action: "scroll", tabId: tab(), coordinate: [200, 200], scroll_direction: "down", scroll_amount: 1 }); // so that the frame shows
    const save = async more => (/ to (.+)$/.exec((await call("export_page", { tabId: tab(), ...more })).text))[1];
    if (!lite) {
      const pdf = fs.readFileSync(await save({ format: "pdf", filename: "loja" }));
      assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
      assert.match(drawing(pdf), /\.8667 \.8667 \.8667 rg/, "the grey box of the page");
      assert.doesNotMatch(drawing(pdf), /\.9686 \.4353 \.3255 rg/, "the frame that says Claude is at work");
    }
    const png = fs.readFileSync(await save({ format: "png" }));
    assert.equal(png.subarray(1, 4).toString(), "PNG");
    assert.ok(png.readUInt32BE(20) > 2500, "the image covers the whole page");
    const html = await save({ format: "html", filename: "../fora/loja.html" });
    assert.match(fs.readFileSync(html, "utf8"), /^<!doctype html>[^]*Loja de fruta/);
    assert.doesNotMatch(fs.readFileSync(html, "utf8"), /zen-mcp-indicator/);
    assert.doesNotMatch(html, /\.\./);
  });

  test("emulate: size, dark mode, user agent, language, offline, reset", async () => {
    await go("/");
    const size = await js("innerWidth + 'x' + innerHeight");
    await call("emulate", { tabId: tab(), device: "iphone", color_scheme: "dark", language: "pt-BR", timezone: "America/New_York" });
    await go("/article");
    assert.equal(await js("[innerWidth, innerHeight, devicePixelRatio].join()"), "393,852,3");
    assert.match(await js("navigator.userAgent"), /iPhone/);
    assert.equal(await js("matchMedia('(prefers-color-scheme: dark)').matches"), "true");
    assert.equal(await js("navigator.language + ' ' + Intl.DateTimeFormat().resolvedOptions().timeZone"), "pt-BR America/New_York");
    await call("emulate", { tabId: tab(), offline: true });
    assert.match(await js("fetch('/api/data').then(() => 'online', () => 'offline')"), /offline/);
    await call("emulate", { tabId: tab(), reset: true });
    await go("/");
    assert.equal(await js("innerWidth + 'x' + innerHeight"), size);
    assert.doesNotMatch(await js("navigator.userAgent"), /iPhone/);
    assert.match((await raw("emulate", { tabId: tab() })).text, /Say what to emulate/);
    assert.ok((await raw("emulate", { tabId: tab(), width: 400 })).error);
  }, full);

  test("wait_for: text, element, address, silence, and what is missing", async () => {
    await go("/");
    await js("setTimeout(() => { const p = document.createElement('p'); p.id = 'tarde'; p.textContent = 'Já   chegou'; document.body.append(p); }, 700); 1");
    const t = Date.now();
    await call("wait_for", { tabId: tab(), text: "já chegou", selector: "#tarde", url: base });
    assert.ok(Date.now() - t >= 400);
    await js("setTimeout(() => document.getElementById('tarde').remove(), 500); 1");
    await call("wait_for", { tabId: tab(), text_gone: "Já chegou" });
    await go("/net");
    await call("wait_for", { tabId: tab(), network_idle: true });
    assert.match((await call("read_network_requests", { tabId: tab(), urlPattern: "missing" })).text, /404/);
    assert.match((await raw("wait_for", { tabId: tab(), text: "helicóptero", timeout: 1 })).text, /still lacks the text "helicóptero"/);
    assert.match((await raw("wait_for", { tabId: tab(), selector: "##" })).text, /not a valid CSS selector/);
  });

  test("site_data: names without values, and clearing", async () => {
    await go("/");
    await js("document.cookie = 'sabor=segredo123'; localStorage.setItem('cesto', 'segredo456'); 1");
    const r = await call("site_data", { action: "list", tabId: tab() });
    assert.match(r.text, /"sabor"/);
    assert.match(r.text, /"cesto"/);
    assert.doesNotMatch(r.text, /segredo/);
    const gone = await answering("Delete", "site_data", { action: "clear", tabId: tab() });
    assert.match(gone.text, /Cleared/);
    assert.match(gone.said, /all ports of 127\.0\.0\.1 share their cookies/);
    await go("/");
    assert.equal(await js("String(document.cookie.length + localStorage.length)"), "0");
  });

  test("zen_media: play and pause", async () => {
    assert.match((await call("zen_media", { action: "list" })).text, /No tab is playing/);
    assert.ok((await raw("zen_media", { action: "play", tabId: 987654 })).error);
    await go("/sound");
    await call("computer", { action: "left_click", tabId: tab(), ref: (await call("read_page", { tabId: tab() })).text.match(/button "Tocar" \[(ref_\w+)\]/)[1] });
    const playing = async want => until(async () => {
      const r = await call("zen_media", { action: "list" });
      return r.text.startsWith("[") && JSON.parse(r.text)[0].playing === want;
    }, `media playing: ${want}`, 8000);
    await playing(true);
    await call("zen_media", { action: "pause", tabId: tab() });
    await playing(false);
    assert.equal(await js("document.querySelector('audio').paused"), "true");
    await call("zen_media", { action: "play", tabId: tab() });
    await playing(true);
    await go("/");
  }, full);
}

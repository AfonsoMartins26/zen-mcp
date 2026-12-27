/**
 * The browser itself: spaces, folders, split view, commands, settings, add-ons.
 *
 * Two things stay out of reach whatever the caller asks for: private windows,
 * and tabs in a space that the user has locked.
 */
import { AddonManager } from "resource://gre/modules/AddonManager.sys.mjs";
import { PrivateBrowsingUtils } from "resource://gre/modules/PrivateBrowsingUtils.sys.mjs";
import { setTimeout } from "resource://gre/modules/Timer.sys.mjs";

const SELF = "zen-mcp@zen-mcp.local";
const ICONS = "chrome://browser/skin/zen-icons/selectable/";

// Look and behaviour only. Locks, sync, sharing, integrations and updates are the user's.
const SETTING = /^zen\.(view|theme|tabs|glance|splitView|folders|urlbar|workspaces|pinned-tab-manager|mediacontrols|downloads|haptic-feedback|library|little-window|browser-toolbar|watermark|startup|ctrlTab|boosts)\./;
const NOT_SETTING = /(debug|\.log$|experimental|enable-overrides|media\.folders)/;

const sleep = ms => new Promise(r => setTimeout(r, ms));

export function browserMethods(extension, Fail) {
  const need = (value, message) => {
    if (!value) {
      throw new Fail(message);
    }
    return value;
  };

  // ── Windows ───────────────────────────────────────────────────────────────

  const usable = win =>
    !win.closed && win.gBrowser && win.gZenWorkspaces?.workspaceEnabled && !win.gZenLittleWindow &&
    !PrivateBrowsingUtils.isWindowPrivate(win);

  const windowId = win => extension.windowManager.getWrapper(win).id;

  const windows = () => [...Services.wm.getEnumerator("navigator:browser")].filter(usable);

  const winOf = id => {
    if (id !== undefined && id !== null) {
      return need(windows().find(w => windowId(w) === id), `No window with id ${id}`);
    }
    const recent = Services.wm.getMostRecentWindow("navigator:browser");
    return need(recent && usable(recent) ? recent : windows()[0], "No normal Zen window is open");
  };

  // ── Lookups ───────────────────────────────────────────────────────────────

  const spaceIdOf = tab => tab.getAttribute("zen-workspace-id") || null;
  const locked = (win, id) => !!id && !!win.gZenWorkspaces.isSpaceLocked?.(id);
  // Zen's own list leaves out a Glance that was opened over an empty tab.
  const realTabs = win =>
    [...new Set([...win.gZenWorkspaces.allStoredTabs, ...win.gBrowser.tabs])]
      .filter(t => t.isConnected && !t.closing && !t.hasAttribute("zen-empty-tab"));
  const folders = win => win.gZenWorkspaces.allTabGroups.filter(g => g.isZenFolder);
  const folderOf = node => {
    let g = node.group;
    while (g && !g.isZenFolder) {
      g = g.group;
    }
    return g || null;
  };

  const tabOf = id => {
    const tab = need(extension.tabManager.get(id, null)?.nativeTab, `No tab with id ${id}`);
    const win = tab.documentGlobal ?? tab.ownerGlobal;
    need(usable(win), `Tab ${id} is not in a normal Zen window`);
    need(!locked(win, spaceIdOf(tab)), `Tab ${id} is in a locked space. Only the user can unlock it.`);
    return { tab, win };
  };

  const tabsOf = ids => {
    need(Array.isArray(ids) && ids.length, "tabIds must list at least one tab");
    const all = ids.map(tabOf);
    const { win } = all[0];
    need(all.every(x => x.win === win), "All tabs must be in the same window");
    return { win, tabs: all.map(x => x.tab) };
  };

  /** Finds one item by id, then by name. Refuses to guess between equal names. */
  const pick = (list, wanted, id, name, what) => {
    const exact = list.find(x => id(x) === wanted);
    if (exact) {
      return exact;
    }
    const named = list.filter(x => (name(x) || "").toLowerCase() === String(wanted).toLowerCase());
    need(named.length < 2, `Several ${what}s are called "${wanted}": ${named.map(id).join(", ")}. Use the id.`);
    return need(named[0], `No ${what} "${wanted}". There is: ${list.map(x => `${name(x)} (${id(x)})`).join(", ") || "none"}`);
  };

  const spaceOf = (win, wanted, { open = true } = {}) => {
    const s = pick(win.gZenWorkspaces.getWorkspaces(), wanted, x => x.uuid, x => x.name, "space");
    need(!open || !locked(win, s.uuid), `The space "${s.name}" is locked. Only the user can unlock it.`);
    return s;
  };

  const folderBy = (win, wanted) => {
    const visible = folders(win).filter(f => !locked(win, spaceIdOf(f)));
    return pick(visible, wanted, f => f.id, f => f.label, "folder");
  };

  const iconUrl = icon => {
    if (/^[a-z0-9-]+$/.test(icon)) {
      return `${ICONS}${icon}.svg`;
    }
    need([...icon].length <= 8 && !/[:/<>&]/.test(icon), "icon must be an emoji or the name of a built-in icon, such as \"book\" or \"rocket\"");
    return icon;
  };
  // Folders draw their icon as an image, so an emoji has to become one, as in Zen's own picker.
  const folderIcon = icon => {
    const url = iconUrl(icon);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><text y="28" font-size="28">${icon}</text></svg>`;
    return url.startsWith(ICONS) ? url : `data:image/svg+xml,${encodeURIComponent(svg)}`;
  };
  const iconName = icon => (icon?.startsWith(ICONS) ? icon.slice(ICONS.length, -4) : icon || "");

  // ── Descriptions ──────────────────────────────────────────────────────────

  const describeTab = (win, tab, splits) => ({
    tabId: extension.tabManager.getWrapper(tab).id,
    title: tab.label || "",
    url: tab.linkedBrowser?.currentURI?.spec || "",
    space: tab.hasAttribute("zen-essential") ? null : spaceIdOf(tab),
    folder: folderOf(tab)?.id ?? null,
    essential: tab.hasAttribute("zen-essential"),
    pinned: !!tab.pinned,
    active: !!tab.selected,
    playing: tab.hasAttribute("soundplaying"),
    muted: tab.hasAttribute("muted"),
    unloaded: tab.hasAttribute("pending"),
    glance: tab.hasAttribute("zen-glance-tab"),
    split: splits.findIndex(s => s.tabs.includes(tab)) + 1 || null,
  });

  const moveToSpace = (win, tab, space) => {
    if (tab.hasAttribute("zen-essential")) {
      win.gZenPinnedTabManager.removeEssentials(tab, true);
    }
    const f = folderOf(tab);
    if (f) {
      win.gBrowser.ungroupTab(tab);
    }
    if (spaceIdOf(tab) !== space.uuid) {
      win.gZenWorkspaces.moveTabToWorkspace(tab, space.uuid);
    }
  };

  const intoFolder = (win, tab, folder) => {
    const space = spaceIdOf(folder);
    if (tab.hasAttribute("zen-essential")) {
      win.gZenPinnedTabManager.removeEssentials(tab, false);
    }
    // Moved here first: letting Zen do it would switch the user to that space.
    if (spaceIdOf(tab) !== space) {
      win.gZenWorkspaces.moveTabToWorkspace(tab, space);
    }
    win.gBrowser.pinTab(tab);
    folder.addTabs([tab.group?.hasAttribute("split-view-group") ? tab.group : tab]);
  };

  const themeFrom = colors => {
    need(Array.isArray(colors) && colors.length <= 3, "colors must list up to 3 hex colours, such as \"#f76f53\"; an empty list restores the default");
    return colors.map((hex, i) => {
      const m = need(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex), `${hex} is not a colour like "#f76f53"`);
      const c = m.slice(1).map(v => parseInt(v, 16));
      const lightness = Math.round(((Math.max(...c) + Math.min(...c)) / 510) * 100);
      return { c, isCustom: false, algorithm: "", isPrimary: i === 0, lightness, type: "explicit-lightness" };
    });
  };

  const settingsList = () =>
    Services.prefs.getChildList("zen.").filter(
      n => SETTING.test(n) && !NOT_SETTING.test(n) && Services.prefs.prefHasDefaultValue(n) && !Services.prefs.prefIsLocked(n)
    ).sort();

  const readSetting = name => {
    const p = Services.prefs;
    const get = b => ({
      [p.PREF_BOOL]: () => b.getBoolPref(name),
      [p.PREF_INT]: () => b.getIntPref(name),
      [p.PREF_STRING]: () => b.getStringPref(name),
    })[p.getPrefType(name)]?.();
    return { name, value: get(p), default: get(p.getDefaultBranch("")), changed: p.prefHasUserValue(name) };
  };

  const media = (win, tab) => {
    const c = tab.linkedBrowser?.browsingContext?.mediaController;
    if (!c?.isActive) {
      return null;
    }
    let meta = null;
    try {
      meta = c.getMetadata();
    } catch (e) {}
    return { c, info: { playing: c.isPlaying, title: meta?.title || "", artist: meta?.artist || "", can: [...c.supportedKeys] } };
  };

  const commands = async () =>
    (await ChromeUtils.importESModule("resource:///modules/ZenUBGlobalActions.sys.mjs")).globalActions;
  const commandId = a => a.l10nId.replace(/^zen-action-/, "");

  // ── Methods ───────────────────────────────────────────────────────────────

  return {
    async state({ windowId: id }) {
      const win = winOf(id);
      const ws = win.gZenWorkspaces;
      const splits = win.gZenViewSplitter?._data || [];
      return {
        windowId: windowId(win),
        spaces: ws.getWorkspaces().map(s => ({
          id: s.uuid, name: s.name, icon: iconName(s.icon), active: s.uuid === ws.activeWorkspace,
          locked: locked(win, s.uuid), container: s.containerTabId || 0,
          colors: (s.theme?.gradientColors || []).filter(c => Array.isArray(c.c))
            .map(({ c }) => `#${c.slice(0, 3).map(v => Math.round(v).toString(16).padStart(2, "0")).join("")}`),
        })),
        folders: folders(win).filter(f => !locked(win, spaceIdOf(f))).map(f => ({
          id: f.id, name: f.label, space: spaceIdOf(f), parent: folderOf(f)?.id ?? null, collapsed: !!f.collapsed, live: !!f.isLiveFolder,
        })),
        tabs: realTabs(win).filter(t => !locked(win, spaceIdOf(t))).map(t => describeTab(win, t, splits)),
      };
    },

    /** Is this tab hidden behind a space lock right now? */
    async tabLocked({ tabId }) {
      const tab = extension.tabManager.get(tabId, null)?.nativeTab;
      const win = tab && (tab.documentGlobal ?? tab.ownerGlobal);
      return !!win?.gZenWorkspaces && locked(win, spaceIdOf(tab));
    },

    async activate({ tabId }) {
      const { tab, win } = tabOf(tabId);
      await win.gZenWorkspaces.switchTabIfNeeded(tab);
      win.focus();
      return win.gBrowser.selectedTab === tab;
    },

    /** Closes without the "Leave site?" dialog, which would hang the call. The caller checks first. */
    async closeTabs({ tabIds }) {
      const { win, tabs } = tabsOf(tabIds);
      for (const t of tabs) {
        win.gBrowser.removeTab(t, { skipPermitUnload: true, animate: false });
      }
      return true;
    },

    async essential({ tabIds, on }) {
      const { win, tabs } = tabsOf(tabIds);
      for (const tab of tabs) {
        if (on) {
          need(win.gZenPinnedTabManager.addToEssentials(tab), "Zen refused: the Essentials are full, or the tab belongs to another container");
        } else if (tab.hasAttribute("zen-essential")) {
          win.gZenPinnedTabManager.removeEssentials(tab, true);
        }
      }
      return true;
    },

    async unload({ tabIds }) {
      const { win, tabs } = tabsOf(tabIds);
      const idle = tabs.filter(t => !t.selected && !t.hasAttribute("pending"));
      await win.gBrowser.explicitUnloadTabs(idle);
      return idle.length;
    },

    async renameTab({ tabId, name }) {
      const { tab, win } = tabOf(tabId);
      if (name) {
        tab.zenStaticLabel = name;
        win.gBrowser._setTabLabel(tab, name, { _zenChangeLabelFlag: true });
      } else {
        delete tab.zenStaticLabel;
        win.gBrowser.setTabTitle(tab);
      }
      return tab.label;
    },

    async moveTabs({ tabIds, space, folder }) {
      const { win, tabs } = tabsOf(tabIds);
      if (folder) {
        const f = folderBy(win, folder);
        need(!f.isLiveFolder, `"${f.label}" is a live folder: Zen fills it by itself`);
        tabs.forEach(t => intoFolder(win, t, f));
      } else {
        const s = spaceOf(win, space);
        tabs.forEach(t => moveToSpace(win, t, s));
      }
      return true;
    },

    // Spaces

    async spaceCreate({ windowId: id, name, icon, container }) {
      const win = winOf(id);
      const ws = win.gZenWorkspaces;
      need(ws.currentWindowIsSyncing, "This window does not have spaces of its own");
      const s = need(await ws.createAndSaveWorkspace(name, icon ? iconUrl(icon) : undefined, true, container || 0), "Zen did not create the space");
      for (let i = 0; i < 40 && !ws.workspaceElement(s.uuid); i++) {
        await sleep(50);
      }
      return s.uuid;
    },

    async spaceUpdate({ windowId: id, space, name, icon, colors, container }) {
      const win = winOf(id);
      const ws = win.gZenWorkspaces;
      const s = spaceOf(win, space);
      if (name) {
        s.name = name;
      }
      if (icon !== undefined) {
        s.icon = icon ? iconUrl(icon) : undefined;
      }
      if (container !== undefined) {
        s.containerTabId = container;
      }
      if (colors) {
        s.theme = { ...(s.theme || {}), type: "gradient", opacity: s.theme?.opacity ?? 0.5, texture: s.theme?.texture ?? 0, gradientColors: themeFrom(colors) };
      }
      ws.saveWorkspace(s);
      const indicator = ws.workspaceElement(s.uuid)?.indicator;
      if (indicator) {
        ws.updateWorkspaceIndicator(s, indicator);
      }
      if (colors) {
        win.gZenThemePicker.invalidateGradientCache(s.uuid);
        if (s.uuid === ws.activeWorkspace) {
          win.gZenThemePicker.onWorkspaceChange(s);
        } else {
          Services.obs.notifyObservers(null, "zen-space-gradient-update");
        }
      }
      return s.uuid;
    },

    async spaceSwitch({ windowId: id, space }) {
      const win = winOf(id);
      const s = spaceOf(win, space);
      await win.gZenWorkspaces.changeWorkspaceWithID(s.uuid);
      return win.gZenWorkspaces.activeWorkspace === s.uuid;
    },

    async spaceMove({ windowId: id, space, index }) {
      const win = winOf(id);
      const s = spaceOf(win, space, { open: false });
      const count = win.gZenWorkspaces.getWorkspaces().length;
      need(Number.isInteger(index) && index >= 0 && index < count, `index must be between 0 and ${count - 1}`);
      await win.gZenWorkspaces.reorderWorkspace(s.uuid, index);
      return true;
    },

    /** What deleting a space or a folder would close, so the user can be asked. */
    async contents({ windowId: id, space, folder }) {
      const win = winOf(id);
      if (folder) {
        const f = folderBy(win, folder);
        return { id: f.id, name: f.label, tabs: realTabs(win).filter(t => f.contains(t)).length };
      }
      const s = spaceOf(win, space);
      return {
        id: s.uuid, name: s.name, spaces: win.gZenWorkspaces.getWorkspaces().length,
        tabs: realTabs(win).filter(t => spaceIdOf(t) === s.uuid && !t.hasAttribute("zen-essential")).length,
      };
    },

    async spaceDelete({ windowId: id, space }) {
      const win = winOf(id);
      const s = spaceOf(win, space);
      need(win.gZenWorkspaces.getWorkspaces().length > 1, "Zen needs at least one space");
      await Promise.race([win.gZenWorkspaces.removeWorkspace(s.uuid), sleep(5000)]);
      return !win.gZenWorkspaces.getWorkspaceFromId(s.uuid);
    },

    async spaceUnload({ windowId: id, space }) {
      const win = winOf(id);
      const s = spaceOf(win, space);
      const idle = realTabs(win).filter(
        t => spaceIdOf(t) === s.uuid && !t.hasAttribute("zen-essential") && !t.selected && !t.hasAttribute("pending")
      );
      await win.gBrowser.explicitUnloadTabs(idle);
      return idle.length;
    },

    // Folders

    async folderCreate({ windowId: id, name, tabIds, space, parent, icon }) {
      const win = tabIds?.length ? tabsOf(tabIds).win : winOf(id);
      const ws = win.gZenWorkspaces;
      const up = parent ? folderBy(win, parent) : null;
      const target = up ? spaceIdOf(up) : space ? spaceOf(win, space).uuid : ws.activeWorkspace;
      need(!locked(win, target), "That space is locked. Only the user can unlock it.");
      const f = win.gZenFolders.createFolder([], {
        label: name, workspaceId: target, ...(up ? { insertAfter: up.groupContainer.lastElementChild } : {}),
      });
      (tabIds?.length ? tabsOf(tabIds).tabs : []).forEach(t => intoFolder(win, t, f));
      if (icon) {
        win.gZenFolders.setFolderUserIcon(f, folderIcon(icon));
      }
      return f.id;
    },

    async folderUpdate({ windowId: id, folder, name, icon, collapsed }) {
      const win = winOf(id);
      const f = folderBy(win, folder);
      if (name) {
        f.labelElement.onRenameFinished(name);
      }
      if (icon !== undefined) {
        win.gZenFolders.setFolderUserIcon(f, icon ? folderIcon(icon) : "");
        f.dispatchEvent(new win.CustomEvent("TabGroupUpdate", { bubbles: true }));
      }
      if (collapsed !== undefined) {
        f.collapsed = collapsed;
      }
      return f.id;
    },

    async folderTakeOut({ tabIds }) {
      const { win, tabs } = tabsOf(tabIds);
      for (const t of tabs.filter(folderOf)) {
        win.gBrowser.ungroupTab(t);
      }
      return true;
    },

    async folderDelete({ windowId: id, folder, keepTabs }) {
      const win = winOf(id);
      const f = folderBy(win, folder);
      const { id: gone } = f;
      // A page may stop this with its "Leave site?" dialog, which is for the user to answer.
      await Promise.race([keepTabs ? f.unpackTabs() : f.delete(), sleep(5000)]);
      for (let i = 0; i < 40 && folders(win).some(x => x.id === gone); i++) {
        await sleep(50);
      }
      return !folders(win).some(x => x.id === gone);
    },

    // Split view and Glance

    async split({ tabIds, layout }) {
      const { win, tabs } = tabsOf(tabIds);
      const splitter = win.gZenViewSplitter;
      need(tabs.length >= 2 && tabs.length <= splitter.MAX_TABS, `Split view takes 2 to ${splitter.MAX_TABS} tabs`);
      const spaces = new Set(tabs.filter(t => !t.hasAttribute("zen-essential")).map(spaceIdOf));
      need(spaces.size < 2, "The tabs are in different spaces. Move them to the same space first.");
      const [space] = spaces;
      if (space && space !== win.gZenWorkspaces.activeWorkspace) {
        await win.gZenWorkspaces.changeWorkspaceWithID(space);
      }
      return !!need(splitter.splitTabs(tabs, layout || "grid"), "Zen did not split these tabs");
    },

    async unsplit({ tabId }) {
      const { tab, win } = tabOf(tabId);
      const at = win.gZenViewSplitter._data.findIndex(g => g.tabs.includes(tab));
      need(at >= 0, `Tab ${tabId} is not in a split view`);
      win.gZenViewSplitter.removeGroup(at);
      const { selectedTab } = win.gBrowser;
      win.gBrowser.selectedTab = selectedTab;
      return true;
    },

    async glance({ windowId: id, url, action }) {
      const win = winOf(id);
      const g = win.gZenGlanceManager;
      if (action === "open") {
        const box = win.gBrowser.tabbox.getBoundingClientRect();
        const tab = need(
          await g.openGlance({
            url, clientX: box.width / 2, clientY: box.height / 2, width: 10, height: 10,
            triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}),
          }),
          "Zen did not open the Glance"
        );
        return extension.tabManager.getWrapper(tab).id;
      }
      const open = need(win.gBrowser.selectedTab?.hasAttribute("zen-glance-tab") && win.gBrowser.selectedTab, "No Glance is open");
      if (action === "expand") {
        await g.fullyOpenGlance();
      } else {
        await g.closeGlance({ onTabClose: true });
      }
      return extension.tabManager.getWrapper(open).id;
    },

    // Commands, media, settings, add-ons

    async commandList({ windowId: id }) {
      const win = winOf(id);
      return (await commands()).map(a => ({ id: commandId(a), label: a.label || "", available: !!a.isAvailable(win) }));
    },

    async commandRun({ windowId: id, command }) {
      const win = winOf(id);
      const a = need((await commands()).find(x => commandId(x) === command), `Unknown command "${command}". Use action "list" to see them.`);
      need(a.isAvailable(win), `"${command}" is not available right now`);
      if (typeof a.command === "function") {
        await a.command(win);
      } else {
        need(win.document.getElementById(a.command), `This Zen has no "${command}" command`).doCommand();
      }
      return a.label || command;
    },

    async mediaList() {
      return windows().flatMap(win =>
        realTabs(win).filter(t => !locked(win, spaceIdOf(t))).map(t => ({ t, m: media(win, t) })).filter(x => x.m)
          .map(({ t, m }) => ({ tabId: extension.tabManager.getWrapper(t).id, tab: t.label, muted: t.hasAttribute("muted"), ...m.info }))
      );
    },

    async mediaControl({ tabId, action, position }) {
      const { tab, win } = tabOf(tabId);
      if (action === "picture_in_picture") {
        tab.linkedBrowser.browsingContext.currentWindowGlobal.getActor("PictureInPictureLauncher")
          .sendAsyncMessage("PictureInPicture:KeyToggle");
        return true;
      }
      const { c } = need(media(win, tab), `Tab ${tabId} is not playing any media`);
      const key = { next: "nexttrack", previous: "previoustrack", seek: "seekto" }[action];
      need(!key || c.supportedKeys.includes(key), `The page does not support "${action}"`);
      ({ play: () => c.play(), pause: () => c.pause("user"), next: () => c.nextTrack(), previous: () => c.prevTrack(), seek: () => c.seekTo(position) })[action]();
      return true;
    },

    async settingsList({ query }) {
      return settingsList().filter(n => !query || n.toLowerCase().includes(query.toLowerCase())).map(readSetting);
    },

    async settingSet({ name, value }) {
      need(settingsList().includes(name), `"${name}" is not a setting that Claude may change. Use action "list" to see them.`);
      const p = Services.prefs;
      const type = { [p.PREF_BOOL]: "boolean", [p.PREF_INT]: "number", [p.PREF_STRING]: "string" }[p.getPrefType(name)];
      if (value === undefined) {
        p.clearUserPref(name);
        return readSetting(name);
      }
      need(typeof value === type && (type !== "number" || Number.isInteger(value)), `${name} takes a ${type === "number" ? "whole number" : type}`);
      ({ boolean: () => p.setBoolPref(name, value), number: () => p.setIntPref(name, value), string: () => p.setStringPref(name, value) })[type]();
      return readSetting(name);
    },

    async addonsList() {
      const addons = (await AddonManager.getAddonsByTypes(["extension", "theme"])).filter(a => !a.isSystem && !a.hidden && !a.isBuiltin);
      const mods = Object.values((await winOf().gZenMods?.getMods()) || {});
      return [
        ...addons.map(a => ({ id: a.id, type: a.type, name: a.name, version: a.version, enabled: a.isActive })),
        ...mods.map(m => ({ id: m.id, type: "mod", name: m.name, version: m.version, enabled: m.enabled === undefined || !!m.enabled })),
      ];
    },

    async addonEnable({ id, on }) {
      need(id !== SELF, "Zen MCP cannot switch itself on or off");
      const mods = winOf().gZenMods;
      if ((await mods?.getMods())?.[id]) {
        await (on ? mods.enableMod(id) : mods.disableMod(id));
        mods.triggerModsUpdate();
        return true;
      }
      const a = need(await AddonManager.getAddonByID(id), `No add-on with id ${id}`);
      need(!a.isSystem && !a.hidden && !a.isBuiltin, "This add-on is part of Zen");
      await (on ? a.enable() : a.disable());
      return a.isActive === on;
    },

    /** The main screen and the ones that windows are on, in CSS pixels. */
    async screens() {
      const manager = Cc["@mozilla.org/gfx/screenmanager;1"].getService(Ci.nsIScreenManager);
      const rect = s => {
        const [x, y, w, h] = [{}, {}, {}, {}];
        s.GetAvailRectDisplayPix(x, y, w, h);
        return { left: x.value, top: y.value, width: w.value, height: h.value };
      };
      const key = r => Object.values(r).join();
      const main = rect(manager.primaryScreen);
      const at = windows().map(w => ({
        windowId: windowId(w), on: rect(manager.screenForRect(w.screenX, w.screenY, w.outerWidth, w.outerHeight)),
      }));
      return { main, windows: at.map(w => ({ windowId: w.windowId, main: key(w.on) === key(main), screen: w.on })) };
    },
  };
}

// ── One page ────────────────────────────────────────────────────────────────

/** Methods that act on the page of a tab the session already works in. */
export const pageMethods = Fail => ({
  async pdf(tab, { landscape, background, scale }) {
    const { print } = ChromeUtils.importESModule("chrome://remote/content/shared/PDF.sys.mjs");
    const settings = print.addDefaultSettings({
      background: background !== false, orientation: landscape ? "landscape" : "portrait",
      page: { width: 21, height: 29.7 }, scale: Math.min(2, Math.max(0.1, scale || 1)),
    });
    return print.printToBytes(tab.linkedBrowser.browsingContext, print.getPrintSettings(settings));
  },

  async emulate(tab, { width, height, dpr, colorScheme, userAgent, offline, language, timezone, print }) {
    const browser = tab.linkedBrowser;
    const bc = browser.browsingContext;
    const set = (key, value) => {
      if (value !== undefined) {
        try {
          bc[key] = value;
        } catch (e) {
          throw new Fail(`Zen refused ${key} = ${JSON.stringify(value)}`);
        }
      }
    };
    set("overrideDPPX", dpr);
    set("prefersColorSchemeOverride", colorScheme);
    set("customUserAgent", userAgent);
    set("forceOffline", offline);
    set("languageOverride", language);
    set("timezoneOverride", timezone);
    set("mediumOverride", print === undefined ? undefined : print ? "print" : "");
    if (width !== undefined) {
      const { style } = browser;
      if (width) {
        style.setProperty("width", `${width}px`);
        style.setProperty("height", `${height}px`);
      } else {
        style.removeProperty("width");
        style.removeProperty("height");
      }
      // Background tabs would otherwise keep their old size.
      browser.ownerDocument.synchronouslyUpdateRemoteBrowserDimensions(true);
    }
    return true;
  },
});

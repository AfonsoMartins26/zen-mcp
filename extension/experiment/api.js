/* global ExtensionAPI, ExtensionCommon, ExtensionUtils, ChromeUtils, Services, Ci, Cc */
"use strict";

const { ExtensionError } = ExtensionUtils;
const ACTOR = "ZenMcp";
const PAGE_SCHEMES = ["http", "https", "file"];
const { setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
// Gecko renamed ownerGlobal to documentGlobal.
const windowOf = node => node?.documentGlobal ?? node?.ownerGlobal ?? null;

this.zenMcp = class extends ExtensionAPI {
  onStartup() {
    this.start();
  }

  start() {
    if (this.chromeHandle) {
      return;
    }
    // A fresh package name per start: ES modules are cached for the lifetime of
    // each process, so an updated extension must not reuse the old URLs.
    const pkg = `zen-mcp-${Date.now()}`;
    const aom = Cc["@mozilla.org/addons/addon-manager-startup;1"].getService(
      Ci.amIAddonManagerStartup
    );
    this.chromeHandle = aom.registerChrome(
      Services.io.newURI("manifest.json", null, this.extension.rootURI),
      [["content", pkg, "experiment/"]]
    );
    const base = `chrome://${pkg}/content`;
    ChromeUtils.registerWindowActor(ACTOR, {
      parent: { esModuleURI: `${base}/ZenMcpParent.sys.mjs` },
      child: { esModuleURI: `${base}/ZenMcpChild.sys.mjs` },
      allFrames: true,
      messageManagerGroups: ["browsers"],
      // The parent side takes only the two messages it validates in
      // ZenMcpParent, and acts on neither.
      safeForUntrustedWebProcess: true,
    });
    this.browserModule = ChromeUtils.importESModule(`${base}/ZenMcpBrowser.sys.mjs`);
    this.ParentActor = ChromeUtils.importESModule(`${base}/ZenMcpParent.sys.mjs`).ZenMcpParent;
  }

  onShutdown() {
    if (!this.chromeHandle) {
      return;
    }
    this.ParentActor.sink = null;
    try {
      ChromeUtils.unregisterWindowActor(ACTOR);
    } catch (e) {}
    this.chromeHandle.destruct();
    this.chromeHandle = null;
  }

  getAPI(context) {
    this.start();
    const { extension } = context;
    const api = this;
    const listeners = new Set();

    const nativeTab = tabId => {
      const tab = extension.tabManager.get(tabId)?.nativeTab;
      if (!tab) {
        throw new ExtensionError(`No tab with id ${tabId}`);
      }
      return tab;
    };

    const actorFor = (bc, browser) => {
      const wgp = bc?.currentWindowGlobal;
      if (!wgp || bc.top !== browser.browsingContext) {
        throw new ExtensionError("The frame is no longer available");
      }
      // Never reach into browser UI, other extensions or about: pages.
      const principal = wgp.documentPrincipal;
      if (!principal.isNullPrincipal && !PAGE_SCHEMES.includes(principal.scheme)) {
        throw new ExtensionError("This page is protected by the browser");
      }
      return wgp.getActor(ACTOR);
    };

    const query = async (browser, bc, name, data) => {
      const res = await actorFor(bc, browser).sendQuery(name, data);
      if (res?.error) {
        throw new ExtensionError(res.error);
      }
      return res?.ok;
    };

    /** Looks a frame up inside this tab only. */
    const frameOf = (browser, frameId) =>
      frameId
        ? browser.browsingContext.getAllBrowsingContextsInSubtree().find(bc => bc.id === frameId)
        : browser.browsingContext;

    /** Descends through iframes, cross-origin ones included, to the real target. */
    const resolvePoint = async (browser, frameId, x, y) => {
      let bc = frameOf(browser, frameId);
      for (let depth = 0; depth < 10; depth++) {
        const hit = await query(browser, bc, "hitTest", { x, y });
        const child = hit.frame && frameOf(browser, hit.frame);
        if (!child?.currentWindowGlobal) {
          break;
        }
        bc = child;
        ({ x, y } = hit);
      }
      return { bc, x, y };
    };

    const focusedFrame = async browser => {
      let bc = browser.browsingContext;
      for (let depth = 0; depth < 10; depth++) {
        const { frame } = await query(browser, bc, "focusedFrame");
        const child = frame && frameOf(browser, frame);
        if (!child?.currentWindowGlobal) {
          break;
        }
        bc = child;
      }
      return bc;
    };

    /**
     * The window of the alert, confirm, prompt or "Leave site?" dialog open over a tab.
     * chrome://remote has a finder too, but it keeps weak references that the
     * garbage collector may clear between two lines of code.
     */
    const findDialog = async tab => {
      const DIALOG = "chrome://global/content/commonDialog.xhtml";
      const look = () => {
        for (const win of Services.wm.getEnumerator(null)) {
          if (win.document.documentURI === DIALOG && win.opener && win.opener === windowOf(tab)) {
            return win;
          }
        }
        const box = tab.linkedBrowser?.tabDialogBox;
        return [box?.getTabDialogManager(), box?.getContentDialogManager()]
          .map(m => m?.dialogs[0]?.frameContentWindow).find(Boolean) || null;
      };
      for (let i = 0; i < 20; i++) {
        const win = look();
        if (!win || win.Dialog?.ui) {
          return win;
        }
        if (![DIALOG, "about:blank"].includes(win.location.href)) {
          return null; // some other panel, such as print preview
        }
        await new Promise(r => setTimeout(r, 25)); // still opening
      }
      return null;
    };

    const methods = {
      async ping() {
        return { version: Services.appinfo.version, name: Services.appinfo.name };
      },

      /** Keeps a background tab rendering while it is being driven. */
      async setActive(tab, { active }) {
        const visible = tab.selected || tab.linkedBrowser.closest?.(".deck-selected, [zen-split]");
        if (active || !visible) {
          tab.linkedBrowser.docShellIsActive = active;
        }
        return tab.linkedBrowser.docShellIsActive;
      },

      async resolvePoint(tab, { frameId, x, y }) {
        const p = await resolvePoint(tab.linkedBrowser, frameId, x, y);
        return { frameId: p.bc.parent ? p.bc.id : 0, x: p.x, y: p.y };
      },

      /** events: [{type, x, y, button, buttons, clickCount, mods, delay}] in one frame. */
      async mouse(tab, { frameId, events }) {
        const browser = tab.linkedBrowser;
        for (const { delay, ...ev } of events) {
          await query(browser, frameOf(browser, frameId), "mouse", ev);
          if (delay) {
            await new Promise(r => setTimeout(r, delay));
          }
        }
        return true;
      },

      async wheel(tab, { frameId, x, y, deltaX, deltaY, mods }) {
        const browser = tab.linkedBrowser;
        return query(browser, frameOf(browser, frameId), "wheel", { x, y, deltaX, deltaY, mods });
      },

      async keys(tab, { keys }) {
        const browser = tab.linkedBrowser;
        return query(browser, await focusedFrame(browser), "keys", { keys });
      },

      async insertText(tab, { text }) {
        const browser = tab.linkedBrowser;
        return query(browser, await focusedFrame(browser), "insertText", { text });
      },

      async clearSelection(tab, { frameId }) {
        const browser = tab.linkedBrowser;
        return query(browser, frameOf(browser, frameId), "clearSelection");
      },

      /** The browser's own error page, if the tab ended up on one. */
      async loadError(tab) {
        const uri = tab.linkedBrowser.documentURI?.spec || "";
        if (!/^about:(neterror|certerror|blocked|httpsonlyerror)/.test(uri)) {
          return null;
        }
        const param = name =>
          decodeURIComponent(new RegExp(`[?&]${name}=([^&]*)`).exec(uri)?.[1] || "").replace(/<[^>]*>/g, " ").trim();
        return { code: param("e") || "error", text: param("d") };
      },

      async evaluate(tab, { code, timeout }) {
        const browser = tab.linkedBrowser;
        return query(browser, browser.browsingContext, "evaluate", { code, timeout });
      },

      async startConsole(tab, { frameId }) {
        const browser = tab.linkedBrowser;
        return query(browser, frameOf(browser, frameId), "startConsole");
      },

      /** Cancels native file pickers for a moment and reports which input asked. */
      async guardPicker(tab, { frameId, ms = 1500 }) {
        const browser = tab.linkedBrowser;
        const { FilePickerHandler } = ChromeUtils.importESModule(
          "chrome://remote/content/shared/webdriver/FilePickerHandler.sys.mjs"
        );
        const caller = {};
        FilePickerHandler.dismissFilePickers(caller);
        setTimeout(() => FilePickerHandler.allowFilePickers(caller), ms);
        return query(browser, frameOf(browser, frameId), "watchPicker", { ms });
      },

      async setPickerFiles(tab, { frameId, files }) {
        const browser = tab.linkedBrowser;
        return query(browser, frameOf(browser, frameId), "setPickerFiles", { files });
      },

      /** Would leaving this page show a "Leave site?" prompt? Never shows it. */
      async canUnload(tab) {
        const browser = tab.linkedBrowser;
        if (!browser.hasBeforeUnload) {
          return true;
        }
        const wgp = browser.browsingContext.currentWindowGlobal;
        return wgp ? wgp.permitUnload("dontUnload", 3000) : true;
      },

      async dialog(tab) {
        const win = await findDialog(tab);
        if (!win) {
          return null;
        }
        const { args, ui } = win.Dialog;
        return { type: args.inPermitUnload ? "beforeunload" : args.promptType, text: ui.infoBody.textContent };
      },

      async closeDialog(tab, { accept, text }) {
        const { ui } = (await findDialog(tab))?.Dialog || {};
        if (!ui) {
          return false;
        }
        if (text !== undefined) {
          ui.loginTextbox.value = text;
        } else {
          (accept || !ui.button1 || ui.button1.hidden ? ui.button0 : ui.button1).click();
        }
        return true;
      },
    };

    Object.assign(methods, this.browserModule.pageMethods(ExtensionError));
    const browserWide = this.browserModule.browserMethods(extension, ExtensionError);

    const guard = async run => {
      try {
        return await run();
      } catch (e) {
        throw e instanceof ExtensionError ? e : new ExtensionError(String(e?.message || e));
      }
    };

    return {
      zenMcp: {
        async call(method, tabId, args) {
          if (!Object.hasOwn(methods, method)) {
            throw new ExtensionError(`Unknown method ${method}`);
          }
          const tab = method === "ping" ? null : nativeTab(tabId);
          return guard(() => methods[method](tab, args || {}));
        },

        /** Browser-wide actions: spaces, folders, settings and so on. */
        async browser(method, args) {
          if (!Object.hasOwn(browserWide, method)) {
            throw new ExtensionError(`Unknown method ${method}`);
          }
          return guard(() => browserWide[method](args || {}));
        },

        onEvent: new ExtensionCommon.EventManager({
          context,
          name: "zenMcp.onEvent",
          register: fire => {
            const listener = (tabId, name, data) => fire.async(tabId, name, data);
            listeners.add(listener);
            api.ParentActor.sink = (bc, name, data) => {
              const browser = bc.top.embedderElement;
              const win = windowOf(browser);
              const tab = win?.gBrowser?.getTabForBrowser(browser);
              if (!tab) {
                return;
              }
              const tabId = extension.tabManager.getWrapper(tab).id;
              const payload = { ...data, frameId: bc.parent ? bc.id : 0 };
              for (const l of listeners) {
                l(tabId, name, payload);
              }
            };
            return () => listeners.delete(listener);
          },
        }).api(),
      },
    };
  }
};

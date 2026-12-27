/** Mouse and keyboard. Trusted events when possible, DOM events otherwise. */
import { ToolError, sleep } from "./util.js";
import { agent, priv, watchDialog } from "./page.js";

const MAC = navigator.platform.startsWith("Mac");

export function parseModifiers(str) {
  const mods = {};
  for (const m of (str || "").toLowerCase().split("+").map(s => s.trim()).filter(Boolean)) {
    const name = MODIFIERS[m];
    if (!name) {
      throw new ToolError(`Unknown modifier "${m}". Use ctrl, shift, alt or cmd.`);
    }
    mods[name] = true;
  }
  return mods;
}

const MODIFIERS = {
  ctrl: "ctrlKey", control: "ctrlKey", shift: "shiftKey", alt: "altKey", option: "altKey", opt: "altKey",
  cmd: "metaKey", command: "metaKey", meta: "metaKey", super: "metaKey", win: "metaKey", windows: "metaKey",
};

const NAMED = {
  enter: "Enter", return: "Enter", tab: "Tab", escape: "Escape", esc: "Escape", backspace: "Backspace",
  delete: "Delete", del: "Delete", insert: "Insert", home: "Home", end: "End",
  pageup: "PageUp", page_up: "PageUp", prior: "PageUp", pagedown: "PageDown", page_down: "PageDown", next: "PageDown",
  up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight",
  arrowup: "ArrowUp", arrowdown: "ArrowDown", arrowleft: "ArrowLeft", arrowright: "ArrowRight",
  shift: "Shift", ctrl: "Control", control: "Control", alt: "Alt", cmd: "Meta", meta: "Meta", capslock: "CapsLock",
};
const CODES = {
  Shift: "ShiftLeft", Control: "ControlLeft", Alt: "AltLeft", Meta: "MetaLeft",
  "-": "Minus", "=": "Equal", "[": "BracketLeft", "]": "BracketRight", "\\": "Backslash", ";": "Semicolon",
  "'": "Quote", ",": "Comma", ".": "Period", "/": "Slash", "`": "Backquote", " ": "Space",
};
const SHIFTED = {
  "!": "1", "@": "2", "#": "3", $: "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0",
  _: "-", "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";", '"': "'", "<": ",", ">": ".", "?": "/", "~": "`",
};

function codeFor(key) {
  if (/^[A-Z][A-Za-z0-9]+$/.test(key)) {
    return CODES[key] || key;
  }
  const base = SHIFTED[key] || key;
  if (/[a-z]/i.test(base) && base.length === 1) {
    return `Key${base.toUpperCase()}`;
  }
  if (/\d/.test(base)) {
    return `Digit${base}`;
  }
  return CODES[base] || "";
}

function parseChord(chord) {
  const parts = chord === "+" ? ["+"] : chord.replace(/\+\+$/, "+plus").split("+");
  const last = parts.pop();
  const mods = parseModifiers(parts.join("+"));
  let key = NAMED[last.toLowerCase()];
  let printable = false;
  if (!key) {
    const f = /^f(\d{1,2})$/i.exec(last);
    if (f) {
      key = `F${f[1]}`;
    } else if (/^space(bar)?$/i.test(last)) {
      key = " ";
      printable = true;
    } else if (last.toLowerCase() === "plus") {
      key = "+";
      printable = true;
    } else if ([...last].length === 1) {
      key = mods.shiftKey && /[a-z]/.test(last) ? last.toUpperCase() : last;
      printable = true;
    } else {
      throw new ToolError(`Unknown key "${last}". Examples: Enter, Tab, Escape, ArrowDown, a, cmd+a.`);
    }
  }
  if (MODIFIERS[last.toLowerCase()] && key.length > 1) {
    mods[MODIFIERS[last.toLowerCase()]] = true;
  }
  const accel = MAC ? mods.metaKey : mods.ctrlKey;
  if (accel && /^[-+=0_]$/.test(key)) {
    throw new ToolError("Page zoom shortcuts are not supported. Use the zoom action to look closer.");
  }
  if (accel && !mods.shiftKey && /^[twnlq]$/i.test(key)) {
    throw new ToolError(
      `${chord} is a browser shortcut and never reaches the page. Use tabs_create_mcp, tabs_close_mcp or navigate instead.`
    );
  }
  const reload = (accel && /^r$/i.test(key)) || key === "F5";
  return { key, printable, code: codeFor(key), mods, reload };
}

export const parseKeys = str => {
  const chords = str === " " ? ["space"] : str.trim().split(/\s+/).filter(Boolean);
  if (!chords.length) {
    throw new ToolError("text is required for the key action");
  }
  return chords.map(parseChord);
};

export async function pressKeys(tabId, keys) {
  if (priv.ready) {
    await watchDialog(tabId, priv.call("keys", tabId, { keys }));
  } else {
    await agent(tabId, "synthKeys", { keys });
  }
}

export async function typeText(tabId, str) {
  // Split so that each call stays short and dialogs are noticed in between.
  const parts = str.replace(/\r\n?/g, "\n").match(/\n|\t|[^\n\t]{1,200}/gu) || [];
  for (const part of parts) {
    if (part === "\n") {
      await pressKeys(tabId, [{ key: "Enter", code: "Enter", printable: false, mods: {} }]);
    } else if (part === "\t") {
      await (priv.ready ? priv.call("insertText", tabId, { text: "\t" }) : agent(tabId, "synthInsert", { text: "\t" }));
    } else {
      await pressKeys(
        tabId,
        [...part].map(c => ({ key: c, code: codeFor(c), printable: true, mods: /[A-Z]/.test(c) || SHIFTED[c] ? { shiftKey: true } : {} }))
      );
    }
  }
}

/** Finds the frame and the point inside it that a top-level coordinate hits. */
export async function targetAt(tabId, x, y) {
  return priv.ready ? priv.call("resolvePoint", tabId, { frameId: 0, x, y }) : { frameId: 0, x, y };
}

async function send(tabId, frameId, events) {
  if (priv.ready) {
    await watchDialog(tabId, priv.call("mouse", tabId, { frameId, events }));
    return;
  }
  for (const { delay, ...ev } of events) {
    await agent(tabId, "synthMouse", ev, frameId);
    if (delay) {
      await sleep(delay);
    }
  }
}

export async function hover(tabId, { frameId, x, y }) {
  // Two moves: some menus only react to movement inside the element.
  await send(tabId, frameId, [
    { type: "mousemove", x: Math.max(0, x - 2), y, delay: 15 },
    { type: "mousemove", x, y },
  ]);
}

export async function click(tabId, { frameId, x, y }, { button = 0, count = 1, mods = {} } = {}) {
  const events = [{ type: "mousemove", x, y, mods, delay: 15 }];
  for (let i = 1; i <= count; i++) {
    events.push({ type: "mousedown", x, y, button, clickCount: i, mods, delay: 20 });
    if (button === 2) {
      events.push({ type: "contextmenu", x, y, button, mods });
    }
    events.push({ type: "mouseup", x, y, button, clickCount: i, mods, delay: i < count ? 30 : 0 });
  }
  await priv.soft("guardPicker", tabId, { frameId });
  await send(tabId, frameId, events);
}

export async function drag(tabId, from, to) {
  const start = await targetAt(tabId, from.x, from.y);
  const dx = start.x - from.x;
  const dy = start.y - from.y;
  const end = { x: to.x + dx, y: to.y + dy };
  const under = await agent(tabId, "at", { x: start.x, y: start.y }, start.frameId);
  if (under.selected) {
    await priv.soft("clearSelection", tabId, { frameId: start.frameId });
  }
  // Real mouse events over draggable elements would start a native drag that
  // follows the user's own cursor, so those get HTML5 drag events instead.
  if (under.draggable && (await agent(tabId, "htmlDrag", { from: start, to: end }, start.frameId))) {
    return;
  }
  const events = [
    { type: "mousemove", ...pick(start), delay: 20 },
    { type: "mousedown", ...pick(start), delay: 50 },
  ];
  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    events.push({
      type: "mousemove", buttons: 1, delay: 12,
      x: start.x + ((end.x - start.x) * i) / steps, y: start.y + ((end.y - start.y) * i) / steps,
    });
  }
  events.push({ type: "mouseup", ...end });
  await send(tabId, start.frameId, events);
}
const pick = ({ x, y }) => ({ x, y });

export async function scroll(tabId, point, dx, dy, mods) {
  const { frameId, x, y } = point;
  const state = () => agent(tabId, "scrollState", { x, y }, frameId);
  const before = await state();
  if (priv.ready) {
    const res = await priv.soft("wheel", tabId, { frameId, x, y, deltaX: dx, deltaY: dy, mods });
    for (let i = 0; i < 6; i++) {
      await sleep(60);
      if ((await state()) !== before) {
        await sleep(200);
        return true;
      }
    }
    if (res?.prevented) {
      return true;
    }
  }
  if (await agent(tabId, "scrollBy", { x, y, dx, dy }, frameId)) {
    return true;
  }
  return frameId ? agent(tabId, "scrollBy", { x: 0, y: 0, dx, dy }) : false;
}

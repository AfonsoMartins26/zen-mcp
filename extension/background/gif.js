/** Records a session's actions as frames and encodes them as an animated GIF. */
import { ToolError, sleep } from "./util.js";
import { capture, viewport } from "./page.js";

const MAX_FRAMES = 100;
const MAX_WIDTH = 1000;

export async function addFrame(session, tabId, action) {
  const rec = session.recording;
  if (!rec?.active || rec.frames.length >= MAX_FRAMES) {
    return;
  }
  try {
    const vp = await viewport(tabId);
    const scale = Math.min(1, MAX_WIDTH / vp.width);
    const { url } = await capture(tabId, { scale, quality: 90 });
    const at = p => p && { x: p.x * scale, y: p.y * scale };
    rec.frames.push({
      url, label: action.label, time: Date.now(),
      click: at(action.click), from: at(action.from), to: at(action.to),
    });
  } catch {
    // A frame that cannot be captured must not fail the action it illustrates.
  }
}

const load = url =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("bad frame"));
    img.src = url;
  });

export async function exportGif(session, { filename, options = {} }) {
  const rec = session.recording;
  if (!rec?.frames.length) {
    throw new ToolError("There are no frames to export. Use start_recording, act on the page, then export.");
  }
  const opt = {
    showClickIndicators: true, showDragPaths: true, showActionLabels: true,
    showProgressBar: true, showWatermark: true, quality: 10, ...options,
  };
  const images = [];
  for (const f of rec.frames) {
    images.push(await load(f.url));
  }
  const width = Math.max(...images.map(i => i.width));
  const height = Math.max(...images.map(i => i.height));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const encoder = new GifEncoder(width, height, Math.min(30, Math.max(1, opt.quality)));

  for (let i = 0; i < rec.frames.length; i++) {
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(images[i], 0, 0);
    overlay(ctx, rec.frames[i], opt, (i + 1) / rec.frames.length, width, height);
    const gap = i + 1 < rec.frames.length ? rec.frames[i + 1].time - rec.frames[i].time : 2500;
    encoder.add(ctx.getImageData(0, 0, width, height).data, Math.min(2500, Math.max(700, gap)));
    await sleep(0);
  }
  const blob = new Blob(encoder.finish(), { type: "image/gif" });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  let name = (filename || `recording-${stamp}.gif`).replace(/[\\/:*?"<>|]/g, "_").replace(/^\.+/, "_");
  if (!/\.gif$/i.test(name)) {
    name += ".gif";
  }
  return { blob, name, width, height, frames: rec.frames.length };
}

export async function download({ blob, name }) {
  const url = URL.createObjectURL(blob);
  try {
    const id = await browser.downloads.download({ url, filename: name, saveAs: false, conflictAction: "uniquify" });
    for (let i = 0; i < 100; i++) {
      const [d] = await browser.downloads.search({ id });
      if (d?.state === "complete") {
        return d.filename;
      }
      if (d?.state === "interrupted") {
        throw new ToolError(`The download failed: ${d.error}`);
      }
      await sleep(100);
    }
    throw new ToolError("The download did not finish in time");
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
}

function overlay(ctx, frame, opt, progress, w, h) {
  const accent = "#f76f53";
  if (opt.showDragPaths && frame.from && frame.to) {
    const { from, to } = frame;
    const a = Math.atan2(to.y - from.y, to.x - from.x);
    ctx.strokeStyle = ctx.fillStyle = "#e03131";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(to.x, to.y);
    ctx.lineTo(to.x - 14 * Math.cos(a - 0.45), to.y - 14 * Math.sin(a - 0.45));
    ctx.lineTo(to.x - 14 * Math.cos(a + 0.45), to.y - 14 * Math.sin(a + 0.45));
    ctx.fill();
  }
  if (opt.showClickIndicators && frame.click) {
    const { x, y } = frame.click;
    ctx.beginPath();
    ctx.arc(x, y, 16, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(247,111,83,.35)";
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = accent;
    ctx.stroke();
  }
  ctx.textBaseline = "middle";
  if (opt.showActionLabels && frame.label) {
    ctx.font = "600 15px system-ui, sans-serif";
    let label = frame.label;
    while (label.length > 4 && ctx.measureText(label).width > w - 60) {
      label = `${label.slice(0, -4)}…`;
    }
    const tw = ctx.measureText(label).width + 24;
    ctx.fillStyle = "rgba(20,20,20,.85)";
    ctx.beginPath();
    ctx.roundRect((w - tw) / 2, h - 52, tw, 32, 8);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.fillText(label, (w - tw) / 2 + 12, h - 35);
  }
  if (opt.showWatermark) {
    ctx.font = "600 12px system-ui, sans-serif";
    const tw = ctx.measureText("Zen MCP").width;
    ctx.fillStyle = "rgba(20,20,20,.55)";
    ctx.beginPath();
    ctx.roundRect(w - tw - 24, 10, tw + 14, 22, 6);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.fillText("Zen MCP", w - tw - 17, 22);
  }
  if (opt.showProgressBar) {
    ctx.fillStyle = "rgba(0,0,0,.15)";
    ctx.fillRect(0, h - 5, w, 5);
    ctx.fillStyle = accent;
    ctx.fillRect(0, h - 5, w * progress, 5);
  }
}

// ── Encoder ─────────────────────────────────────────────────────────────────

const TRANSPARENT = 255;

/** GIF89a with a palette per frame; pixels equal to the previous frame are skipped. */
export class GifEncoder {
  constructor(width, height, quality) {
    this.width = width;
    this.height = height;
    this.step = quality;
    this.previous = null;
    this.parts = [
      bytes("GIF89a"), u16(width), u16(height), Uint8Array.of(0x70, 0, 0),
      // Loop forever
      Uint8Array.of(0x21, 0xff, 11), bytes("NETSCAPE2.0"), Uint8Array.of(3, 1, 0, 0, 0),
    ];
  }

  add(rgba, delayMs) {
    const n = this.width * this.height;
    const { palette, lookup } = quantize(rgba, n, this.step);
    const pixels = new Uint8Array(n);
    const prev = this.previous;
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      if (prev && Math.abs(prev[p] - rgba[p]) + Math.abs(prev[p + 1] - rgba[p + 1]) + Math.abs(prev[p + 2] - rgba[p + 2]) < 6) {
        pixels[i] = TRANSPARENT;
      } else {
        pixels[i] = lookup(rgba[p], rgba[p + 1], rgba[p + 2]);
      }
    }
    this.previous = rgba;
    this.parts.push(
      Uint8Array.of(0x21, 0xf9, 4, 0b00000101), u16(Math.round(delayMs / 10)), Uint8Array.of(TRANSPARENT, 0),
      Uint8Array.of(0x2c, 0, 0, 0, 0), u16(this.width), u16(this.height), Uint8Array.of(0x87),
      palette, Uint8Array.of(8), ...lzw(pixels), Uint8Array.of(0)
    );
  }

  finish() {
    return [...this.parts, Uint8Array.of(0x3b)];
  }
}

const bytes = s => Uint8Array.from(s, c => c.charCodeAt(0));
const u16 = v => Uint8Array.of(v & 255, v >> 8);

/** Median cut over a 15-bit histogram. */
function quantize(rgba, n, step) {
  const count = new Uint32Array(32768);
  for (let i = 0; i < n; i += step) {
    const p = i * 4;
    count[((rgba[p] >> 3) << 10) | ((rgba[p + 1] >> 3) << 5) | (rgba[p + 2] >> 3)]++;
  }
  const colors = [];
  for (let c = 0; c < 32768; c++) {
    if (count[c]) {
      colors.push(c);
    }
  }
  const ch = [c => c >> 10, c => (c >> 5) & 31, c => c & 31];
  const box = list => {
    let best = 0;
    let range = -1;
    let total = 0;
    for (const c of list) {
      total += count[c];
    }
    ch.forEach((f, k) => {
      let lo = 31;
      let hi = 0;
      for (const c of list) {
        const v = f(c);
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
      if (hi - lo > range) {
        range = hi - lo;
        best = k;
      }
    });
    return { list, axis: best, range, total };
  };
  const boxes = [box(colors)];
  while (boxes.length < 255) {
    let pick = -1;
    let score = 0;
    boxes.forEach((b, i) => {
      const s = b.list.length > 1 ? b.range * Math.sqrt(b.total) : 0;
      if (s > score) {
        score = s;
        pick = i;
      }
    });
    if (pick < 0) {
      break;
    }
    const b = boxes[pick];
    const f = ch[b.axis];
    b.list.sort((x, y) => f(x) - f(y));
    let acc = 0;
    let cut = 1;
    for (let i = 0; i < b.list.length - 1; i++) {
      acc += count[b.list[i]];
      cut = i + 1;
      if (acc >= b.total / 2) {
        break;
      }
    }
    boxes.splice(pick, 1, box(b.list.slice(0, cut)), box(b.list.slice(cut)));
  }
  const palette = new Uint8Array(768);
  boxes.forEach((b, i) => {
    const sum = [0, 0, 0];
    for (const c of b.list) {
      ch.forEach((f, k) => {
        sum[k] += f(c) * count[c];
      });
    }
    sum.forEach((s, k) => {
      const v = Math.round(s / Math.max(1, b.total));
      palette[i * 3 + k] = (v << 3) | (v >> 2);
    });
  });
  const cache = new Int16Array(32768).fill(-1);
  const size = boxes.length;
  const lookup = (r, g, b) => {
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    if (cache[key] >= 0) {
      return cache[key];
    }
    let best = 0;
    let dist = Infinity;
    for (let i = 0; i < size; i++) {
      const dr = palette[i * 3] - r;
      const dg = palette[i * 3 + 1] - g;
      const db = palette[i * 3 + 2] - b;
      const d = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
      if (d < dist) {
        dist = d;
        best = i;
      }
    }
    cache[key] = best;
    return best;
  };
  return { palette, lookup };
}

function lzw(pixels) {
  const CLEAR = 256;
  const END = 257;
  let out = new Uint8Array(Math.max(1024, pixels.length >> 1));
  let len = 0;
  let acc = 0;
  let bits = 0;
  let size = 9;
  const emit = code => {
    acc |= code << bits;
    bits += size;
    while (bits >= 8) {
      if (len === out.length) {
        const bigger = new Uint8Array(out.length * 2);
        bigger.set(out);
        out = bigger;
      }
      out[len++] = acc & 255;
      acc >>>= 8;
      bits -= 8;
    }
  };
  let table = new Map();
  let next = 258;
  emit(CLEAR);
  let prefix = pixels[0];
  for (let i = 1; i < pixels.length; i++) {
    const px = pixels[i];
    const key = (prefix << 8) | px;
    const code = table.get(key);
    if (code !== undefined) {
      prefix = code;
      continue;
    }
    emit(prefix);
    if (next < 4096) {
      table.set(key, next++);
      if (next - 1 === 1 << size && size < 12) {
        size++;
      }
    } else {
      emit(CLEAR);
      table = new Map();
      next = 258;
      size = 9;
    }
    prefix = px;
  }
  emit(prefix);
  // The decoder adds one more entry after this code, which may widen it.
  if (next === 1 << size && size < 12) {
    size++;
  }
  emit(END);
  if (bits > 0) {
    size = 8;
    emit(0);
  }
  const blocks = [];
  for (let i = 0; i < len; i += 255) {
    const n = Math.min(255, len - i);
    blocks.push(Uint8Array.of(n), out.slice(i, i + n));
  }
  return blocks;
}

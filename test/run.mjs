/** End-to-end tests against a real, isolated Zen. Usage: node test/run.mjs [--lite] [--window] [filter] */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Client, Zen, root, site, sleep, until } from "./harness.mjs";
import { pages } from "./pages.mjs";
import { zenTests } from "./zen-tests.mjs";

const args = process.argv.slice(2);
const lite = args.includes("--lite");
const filter = args.find(a => !a.startsWith("--"));

const zen = new Zen();
zen.prefs(lite ? { "extensions.experiments.enabled": false } : {});
zen.nativeHost();
const work = path.join(zen.dir, "work");
fs.mkdirSync(work);
fs.writeFileSync(path.join(work, "nota.txt"), "conteúdo ação");
fs.writeFileSync(path.join(work, "outra.txt"), "dois");
fs.writeFileSync(path.join(work, ".env"), "SECRET=1");

const map = {};
const { server, port } = await site(map);
const base = `http://127.0.0.1:${port}`;
const other = `http://localhost:${port}`;
Object.assign(map, pages(other));

let c;
let tab;
const results = [];
const js = async code => (await c.call("javascript_tool", { action: "javascript_exec", tabId: tab, text: code })).text;
const act = (action, more = {}) => c.call("computer", { action, tabId: tab, ...more });
const go = (p, more = {}) => c.call("navigate", { url: base + p, tabId: tab, ...more });
const ref = async query => {
  const { text } = await c.call("find", { query, tabId: tab });
  const m = /- (ref_\w+):/.exec(text);
  assert.ok(m, `no ref for ${query}: ${text}`);
  return m[1];
};
const png = img => Buffer.from(img.data, "base64");
/** Width and height of a JPEG or PNG. */
function size(img) {
  const b = png(img);
  if (img.mimeType === "image/png") {
    return [b.readUInt32BE(16), b.readUInt32BE(20)];
  }
  for (let i = 2; i < b.length; ) {
    const marker = b[i + 1];
    if (marker >= 0xc0 && marker <= 0xc3) {
      return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
    }
    i += 2 + b.readUInt16BE(i + 2);
  }
  throw new Error("no size");
}
/** Clicks a button in the extension's own permission window. */
async function answer(label) {
  const ctx = await until(async () => (await zen.bidi.contexts()).find(x => x.url.includes("ui/prompt.html")), "prompt window");
  await until(() => zen.bidi.eval(ctx.context, "document.querySelectorAll('button').length > 0"), "prompt buttons");
  const body = await zen.bidi.eval(ctx.context, "document.body.innerText");
  await zen.bidi.eval(ctx.context, `void [...document.querySelectorAll('button')].find(b => b.textContent === ${JSON.stringify(label)}).click()`).catch(() => {});
  return body;
}

const tests = [];
const test = (name, fn, { trusted = false } = {}) => tests.push({ name, fn, trusted });

/** Parameters of each Claude in Chrome tool; ! marks the required ones. */
const CHROME = {
  browser_batch: "actions!",
  computer: "action! action_summary coordinate duration modifiers ref region repeat save_to_disk scale scroll_amount scroll_direction start_coordinate tabId! text",
  file_upload: "paths ref! tabId!", // plus "files", which the Chrome client fills in by itself
  find: "query! tabId!",
  form_input: "action_summary ref! tabId! value!",
  get_page_text: "max_chars tabId!",
  gif_creator: "action! download filename options tabId!",
  javascript_tool: "action! tabId! text!",
  list_connected_browsers: "",
  navigate: "force newTab tabId url!",
  read_console_messages: "clear limit onlyErrors pattern tabId!",
  read_network_requests: "clear limit tabId! urlPattern",
  read_page: "depth filter max_chars ref_id tabId!",
  resize_window: "height! tabId! width!",
  select_browser: "deviceId!",
  switch_browser: "",
  tabs_close_mcp: "tabId!",
  tabs_context_mcp: "createIfEmpty",
  tabs_create_mcp: "",
  upload_image: "coordinate filename imageId! ref tabId!",
};
const CHROME_ACTIONS = "double_click hover key left_click left_click_drag right_click screenshot scroll scroll_to triple_click type wait zoom";

test("has the 20 tools of Claude in Chrome with the same parameters, and its own", async () => {
  const { result } = await c.request("tools/list", {});
  const mine = Object.fromEntries(result.tools.map(t => [
    t.name,
    Object.keys(t.inputSchema.properties).sort().map(k => k + (t.inputSchema.required.includes(k) ? "!" : "")).join(" "),
  ]));
  mine.file_upload = mine.file_upload.replace("paths!", "paths");
  const own = Object.keys(mine).filter(n => !Object.hasOwn(CHROME, n));
  assert.equal(own.length, 18);
  own.forEach(n => delete mine[n]);
  assert.deepEqual(mine, CHROME);
  const actions = result.tools.find(t => t.name === "computer").inputSchema.properties.action.enum;
  assert.equal([...actions].sort().join(" "), CHROME_ACTIONS);
});

test("asks before the first use of a site; deny blocks, always is remembered", async () => {
  const denied = c.raw("navigate", { url: `${other}/article` });
  assert.match(await answer("Deny"), new RegExp(`localhost:${port}`));
  const d = await denied;
  assert.ok(d.error);
  assert.match(d.text, /declined/);
  const ok = c.raw("navigate", { url: base });
  await answer("Always allow");
  const r = await ok;
  assert.ok(!r.error, r.text);
  assert.match(r.text, /"title": "Início"/);
  tab = Number(/tabId: (\d+)/.exec(r.text)[1]);
  const again = await go("/article");
  assert.match(again.text, /Navigated to .*article/);
});

test("the user's own tabs are out of reach", async () => {
  const { text } = await c.call("tabs_context_mcp");
  assert.equal(JSON.parse(text).availableTabs.length, 1);
  const r = await c.raw("get_page_text", { tabId: 9999 });
  assert.match(r.text, /not in this session's group/);
});

test("navigate: back, forward, redirect, errors", async () => {
  await go("/");
  await go("/article");
  assert.match((await c.call("navigate", { url: "back", tabId: tab })).text, new RegExp(`back to ${base}/\n`));
  assert.match((await c.call("navigate", { url: "forward", tabId: tab })).text, /forward to .*article/);
  assert.match((await go("/old")).text, /Navigated to .*article/);
  for (const url of ["javascript:alert(1)", "about:config", "file:///etc/passwd"]) {
    const r = await c.raw("navigate", { url, tabId: tab });
    assert.ok(r.error, `${url} should fail: ${r.text}`);
  }
  const closed = await site({});
  await new Promise(r => closed.server.close(r));
  const pending = c.raw("navigate", { url: `http://127.0.0.1:${closed.port}/`, tabId: tab });
  await answer("Allow for this session");
  const refused = await pending;
  assert.match(refused.text, /Could not load/);
  assert.ok(refused.error, refused.text);
});

test("navigate: a path is relative to the page the tab is on", async () => {
  await go("/article");
  const to = async url => (await c.call("navigate", { url, tabId: tab })).text;
  assert.match(await to("/?a=1"), new RegExp(`Navigated to ${base}/\\?a=1\n`));
  assert.match(await to("?a=2"), new RegExp(`Navigated to ${base}/\\?a=2\n`));
  assert.match(await to("./article"), new RegExp(`Navigated to ${base}/article\n`));
  const nowhere = await c.raw("navigate", { url: "/article", newTab: true });
  assert.ok(nowhere.error);
  assert.match(nowhere.text, /full address/);
  const beside = await c.call("navigate", { url: "/article", tabId: tab, newTab: true });
  assert.match(beside.text, new RegExp(`Navigated to ${base}/article\n`));
  await c.call("tabs_close_mcp", { tabId: Number(/Executed on tabId: (\d+)/.exec(beside.text)[1]) });
});

test("screenshot has the announced size, and scale and zoom work", async () => {
  await go("/");
  const s = await act("screenshot");
  const [, w, h] = /(\d+)x(\d+) viewport/.exec(s.text).map(Number);
  const got = size(s.images[0]);
  assert.ok(Math.abs(got[0] - w) <= 1 && Math.abs(got[1] - h) <= 1, `${got} vs ${w}x${h}`);
  assert.ok(png(s.images[0]).length > 5000);
  const half = await act("screenshot", { scale: 0.5 });
  assert.ok(Math.abs(size(half.images[0])[0] - w / 2) <= 1);
  const z = await act("zoom", { region: [0, 0, 200, 100] });
  assert.ok(size(z.images[0])[0] >= 700, String(size(z.images[0])));
  const saved = await act("screenshot", { save_to_disk: true });
  const file = /Saved to (.*)/.exec(saved.text)[1];
  assert.ok(fs.statSync(file).size > 5000);
  fs.rmSync(file);
});

test("read_page: roles, names, values, shadow DOM, hidden secrets", async () => {
  await go("/");
  const { text } = await c.call("read_page", { tabId: tab });
  assert.match(text, /heading "Loja de fruta" \[ref_\d+\] level=1/);
  assert.match(text, /textbox "Nome" \[ref_\d+\] type="text"/);
  assert.match(text, /combobox "País.*value="Portugal"/);
  assert.match(text, /button "Botão na sombra"/);
  assert.match(text, /button "Botão do fundo"/);
  assert.ok(!text.includes("hunter2"), "password leaked");
  const inter = (await c.call("read_page", { tabId: tab, filter: "interactive" })).text;
  assert.match(inter, /button "Enviar"/);
  assert.ok(!inter.includes("Botão do fundo"), "off-screen element listed");
  assert.ok(!inter.includes("heading"));
  const form = /form [^\n]*\[(ref_\d+)\]/.exec(text)[1];
  const part = (await c.call("read_page", { tabId: tab, ref_id: form })).text;
  assert.ok(part.includes("Enviar") && !part.includes("Loja de fruta"));
  const cutOff = (await c.call("read_page", { tabId: tab, max_chars: 300 })).text;
  assert.match(cutOff, /Output truncated/);
});

test("fields are named by their label, without the options or text inside it", async () => {
  await go("/labels");
  const { text } = await c.call("read_page", { tabId: tab });
  assert.match(text, /combobox "País" \[/);
  assert.match(text, /textbox "Morada" \[/);
  assert.match(text, /"Cidade" \[/);
  assert.match(text, /option "Espanha"/);
  assert.match((await c.call("find", { query: "Espanha", tabId: tab })).text, /Espanha/);
  await go("/");
});

test("find: Portuguese and English, by purpose and by text", async () => {
  const first = async q => (await c.call("find", { query: q, tabId: tab })).text.split("\n").find(l => l.startsWith("- "));
  assert.match(await first("search bar"), /Pesquisar produtos/);
  assert.match(await first("add to cart button"), /manga ao carrinho/);
  assert.match(await first("submit button"), /Enviar/);
  assert.match(await first("campo de email"), /Email/);
  assert.match(await first("password field"), /Palavra-passe/);
  assert.match(await first("Botão na sombra"), /Botão na sombra/);
  const none = await c.call("find", { query: "helicopter schedule", tabId: tab });
  assert.match(none.text, /No elements match/);
});

test("clicks by ref and coordinate, single, double, triple, right", async () => {
  await go("/");
  await act("left_click", { ref: await ref("manga carrinho") });
  await act("left_click", { ref: await ref("Botão na sombra") });
  const [x, y] = JSON.parse(await js("const r=document.getElementById('buy').getBoundingClientRect(); JSON.stringify([r.x+r.width/2, r.y+r.height/2])"));
  const [vw] = JSON.parse(await js("JSON.stringify([innerWidth])"));
  const shot = await act("screenshot");
  const k = Number(/(\d+)x/.exec(shot.text)[1]) / vw;
  const at = [x * k, y * k];
  await act("double_click", { coordinate: at });
  await act("right_click", { coordinate: at });
  const ev = JSON.parse(await js("events.filter(e=>/buy|shadow|sh$/.test(e.t))"));
  const count = t => ev.filter(e => e.t === t).length;
  assert.equal(count("click:buy"), 3, JSON.stringify(ev));
  assert.equal(count("dblclick:buy"), 1);
  assert.equal(count("contextmenu:buy"), 1);
  assert.equal(count("shadow"), 1);
  if (!lite) {
    assert.ok(ev.every(e => e.trusted), `untrusted: ${JSON.stringify(ev)}`);
  }
  await js("document.getElementById('name').value='uma frase inteira'");
  await act("triple_click", { ref: await ref("Nome field") });
  await act("type", { text: "x" });
  assert.equal(await js("document.getElementById('name').value"), "x");
  const far = await act("left_click", { ref: await ref("Botão do fundo") });
  assert.match(far.text, /Clicked/);
  assert.match(await js("events.at(-1).t"), /click:far/);
});

test("click has a tool of its own, and computer takes it as an action", async () => {
  await go("/");
  const buy = await ref("manga carrinho");
  const shot = await act("screenshot");
  const [x, y] = JSON.parse(await js("const r=document.getElementById('buy').getBoundingClientRect(); JSON.stringify([r.x+r.width/2, r.y+r.height/2].map(v => v/innerWidth))"));
  const width = Number(/(\d+)x/.exec(shot.text)[1]);
  assert.equal((await c.call("click", { tabId: tab, ref: buy })).text, `Clicked ${buy}`);
  await c.call("click", { tabId: tab, coordinate: [x * width, y * width] });
  await c.call("browser_batch", { actions: [{ name: "click", input: { tabId: tab, ref: buy } }] });
  await act("click", { ref: buy });
  const clicks = JSON.parse(await js("events.filter(e => e.t === 'click:buy')"));
  assert.equal(clicks.length, 4);
  assert.ok(lite || clicks.every(e => e.trusted));
  assert.match((await c.raw("click", { tabId: tab })).text, /needs a coordinate or a ref/);
});

test("typing: accents, emoji, Enter submits, shortcuts and repeat", async () => {
  await go("/");
  await act("left_click", { ref: await ref("Nome field") });
  await act("type", { text: "João Ação €5 🍋 A!" });
  assert.equal(await js("document.getElementById('name').value"), "João Ação €5 🍋 A!");
  await act("key", { text: "cmd+a" });
  await act("key", { text: "Backspace" });
  assert.equal(await js("document.getElementById('name').value"), "");
  await act("type", { text: "abcdef" });
  await act("key", { text: "Backspace", repeat: 3 });
  assert.equal(await js("document.getElementById('name').value"), "abc");
  await act("key", { text: "Tab" });
  assert.equal(await js("document.activeElement.id"), "mail");
  await act("key", { text: "shift+Tab" });
  assert.equal(await js("document.activeElement.id"), "name");
  await act("key", { text: "Return" });
  assert.match(await js("events.map(e=>e.t)"), /submit/);
  await act("left_click", { ref: await ref("Notas") });
  await act("type", { text: "linha 1\nlinha 2\tfim" });
  assert.equal(await js("document.getElementById('notes').value"), "linha 1\nlinha 2\tfim");
  await act("left_click", { ref: await ref("Editor") });
  await act("type", { text: "rico" });
  assert.equal(await js("document.getElementById('rich').textContent"), "rico");
  for (const k of ["cmd+t", "cmd++", "banana"]) {
    assert.ok((await c.raw("computer", { action: "key", tabId: tab, text: k })).error, k);
  }
});

test("macOS editing shortcuts and clipboard", async () => {
  await js("const n=document.getElementById('notes'); n.value='um dois tres'; n.focus(); n.setSelectionRange(12,12)");
  await act("key", { text: "alt+Backspace" });
  assert.equal(await js("document.getElementById('notes').value"), "um dois ");
  await act("key", { text: "cmd+Left" });
  await act("type", { text: ">" });
  assert.equal(await js("document.getElementById('notes').value"), ">um dois ");
  await act("key", { text: "shift+cmd+Right" });
  await act("key", { text: "Delete" });
  assert.equal(await js("document.getElementById('notes').value"), ">");
}, { trusted: true });

test("hover, scroll and scroll_to", async () => {
  await go("/");
  await act("hover", { ref: await ref("Passa aqui") });
  assert.match(await js("events.map(e=>e.t)"), /hover/);
  assert.equal(await js("document.getElementById('menu').matches(':hover')"), lite ? "false" : "true");
  await act("hover", { ref: await ref("Aceito os termos") });
  assert.equal(await js("document.getElementById('menu').matches(':hover')"), "false");
  await js("scrollTo(0,0)");
  await act("scroll", { scroll_direction: "down", scroll_amount: 5, coordinate: [600, 20] });
  const y = Number(await js("scrollY"));
  assert.ok(y > 200, `scrollY ${y}`);
  await act("scroll", { scroll_direction: "up", scroll_amount: 10, coordinate: [600, 20] });
  assert.equal(await js("scrollY"), "0");
  await js("document.getElementById('box').scrollIntoView({block:'center'})");
  const at = JSON.parse(await js("const b=document.getElementById('box').getBoundingClientRect(); JSON.stringify([b.x+50,b.y+40,scrollY])"));
  await act("scroll", { scroll_direction: "down", scroll_amount: 2, coordinate: at.slice(0, 2) });
  assert.ok(Number(await js("document.getElementById('box').scrollTop")) > 100, "inner box did not scroll");
  assert.equal(await js("scrollY"), String(at[2]));
  await act("scroll_to", { ref: await ref("Botão do fundo") });
  assert.ok(Number(await js("scrollY")) > 1000);
  const end = await act("scroll", { scroll_direction: "down", scroll_amount: 10 }).then(() => act("scroll", { scroll_direction: "down", scroll_amount: 10 }));
  assert.match(end.text, /Nothing scrolled/);
});

test("scrolling respects pages that handle the wheel", async () => {
  await go("/wheel");
  await act("scroll", { scroll_direction: "down", scroll_amount: 3, coordinate: [100, 100] });
  assert.equal(await js("scrollY"), "0");
  assert.ok(Number(await js("w")) > 0);
}, { trusted: true });

test("form_input: text, select, checkbox, date, range, rich text", async () => {
  await go("/");
  const set = async (q, value) => c.call("form_input", { tabId: tab, ref: await ref(q), value });
  await set("campo Email", "a@b.pt");
  await set("País", "França");
  await set("Aceito os termos", true);
  await set("Data", "2026-12-27");
  await set("Volume", 7);
  await set("Editor", "texto rico");
  const v = JSON.parse(await js("const g=i=>document.getElementById(i); JSON.stringify([g('mail').value,g('country').value,g('terms').checked,g('date').value,g('vol').value,g('rich').textContent])"));
  assert.deepEqual(v, ["a@b.pt", "fr", true, "2026-12-27", "7", "texto rico"]);
  const bad = await c.raw("form_input", { tabId: tab, ref: await ref("País"), value: "Marte" });
  assert.match(bad.text, /not found.*Portugal/);
  const sel = await c.raw("computer", { action: "left_click", tabId: tab, ref: await ref("País") });
  assert.match(sel.text, /form_input/);
  const gone = await c.raw("form_input", { tabId: tab, ref: "ref_99999", value: "x" });
  assert.match(gone.text, /no longer on the page/);
});

test("get_page_text prefers the article", async () => {
  await go("/article");
  const { text } = await c.call("get_page_text", { tabId: tab });
  assert.match(text, /Source element: <article>/);
  assert.match(text, /frutos tropicais/);
  assert.ok(!text.includes("rodapé"));
});

test("javascript_tool: await, statements, errors, redaction", async () => {
  await go("/");
  assert.equal(await js("1+1"), "2");
  assert.equal(await js("document.title"), "Início");
  assert.equal(await js("await new Promise(r=>setTimeout(()=>r('esperei'),50))"), "esperei");
  assert.equal(await js("const a = await Promise.resolve(20);\nconst b = 22;\na + b"), "42");
  assert.equal(await js("const a = 1; a"), "1");
  assert.equal(await js("const a = 2; a"), "2");
  assert.equal(await js("return 5"), "5");
  assert.deepEqual(JSON.parse(await js("({a:[1,{b:null}],m:new Map([[1,2]])})")), { a: [1, { b: null }], m: [[1, 2]] });
  assert.match(await js("document.querySelector('h1')"), /<h1>/);
  assert.equal(await js("undefined"), "undefined");
  const e = await c.raw("javascript_tool", { action: "javascript_exec", tabId: tab, text: "naoExiste.x" });
  assert.ok(e.error);
  assert.match(e.text, /ReferenceError: naoExiste/);
  const rej = await c.raw("javascript_tool", { action: "javascript_exec", tabId: tab, text: "await Promise.reject(new Error('não'))" });
  assert.match(rej.text, /Error: não/);
  const syn = await c.raw("javascript_tool", { action: "javascript_exec", tabId: tab, text: "let 5x" });
  assert.match(syn.text, /SyntaxError/);
  await js("document.cookie='sid=segredo'; document.cookie='b=2'; 1");
  assert.match(await js("document.cookie"), /BLOCKED/);
  assert.match(await js("({token:'abcdef'})"), /BLOCKED/);
});

test("javascript_tool works under a strict CSP", async () => {
  await go("/csp");
  assert.equal(await js("document.getElementById('p').textContent"), "rígida");
}, { trusted: true });

test("console: earlier messages, errors, live messages, filters", async () => {
  await go("/");
  await sleep(200);
  const all = (await c.call("read_console_messages", { tabId: tab })).text;
  assert.match(all, /olá consola \{"a":1\}/);
  assert.match(all, /WARNING.*aviso de teste/);
  assert.match(all, /rebentou de propósito/);
  await js("console.error('ao vivo', 7)");
  const errs = (await c.call("read_console_messages", { tabId: tab, onlyErrors: true })).text;
  assert.match(errs, /ao vivo 7/);
  assert.ok(!errs.includes("aviso de teste"));
  const one = (await c.call("read_console_messages", { tabId: tab, pattern: "aviso|nada", clear: true })).text;
  assert.match(one, /Found \d+ console message/);
  assert.match((await c.call("read_console_messages", { tabId: tab })).text, /No console messages/);
}, { trusted: true });

test("network: requests, status, filter, redaction", async () => {
  await go("/net");
  await until(async () => (await js("document.title")) === "Rede pronta", "fetches");
  const { text } = await c.call("read_network_requests", { tabId: tab, urlPattern: "/api/" });
  assert.match(text, /GET .*\/api\/data\?access_token=REDACTED&page=2\n {2}status: 200/);
  assert.match(text, /\/api\/missing\n {2}status: 404/);
  assert.ok(!text.includes("segredo123"));
});

test("iframes, same and cross origin: read, click, type, scroll", async () => {
  const p = go("/frames");
  await p;
  const { text } = await c.call("read_page", { tabId: tab });
  const buttons = [...text.matchAll(/button "Botão de dentro" \[(ref_\w+)\]/g)].map(m => m[1]);
  assert.equal(buttons.length, 2, text);
  await act("left_click", { ref: buttons[1] });
  await sleep(100);
  const after = (await c.call("read_page", { tabId: tab })).text;
  assert.match(after, lite ? /clicado false/ : /clicado true/);
  if (lite) {
    return;
  }
  // By coordinate, through border and padding, into the cross-origin frame.
  const vp = Number(/Viewport: (\d+)/.exec(after)[1]);
  const k = vp / Number(await js("innerWidth"));
  for (const id of ["same", "cross"]) {
    await go("/frames");
    const [x, y] = JSON.parse(await js(`const r=document.getElementById('${id}').getBoundingClientRect(); JSON.stringify([r.x,r.y])`));
    await act("left_click", { coordinate: [(x + 12 + 60) * k, (y + 12 + 30) * k] });
    assert.match((await c.call("read_page", { tabId: tab })).text, /clicado true/, id);
  }
  const field = [...(await c.call("read_page", { tabId: tab })).text.matchAll(/textbox "Campo de dentro" \[(ref_\w+)\]/g)][1][1];
  await act("left_click", { ref: field });
  await act("type", { text: "olá moldura" });
  assert.match((await c.call("read_page", { tabId: tab })).text, /value="olá moldura"/);
});

test("dialogs: reported, accepted, dismissed, filled in", async () => {
  await go("/dialogs");
  const a = await c.raw("computer", { action: "left_click", tabId: tab, ref: await ref("Alerta") });
  assert.match(a.text, /alert dialog: "atenção!"/);
  assert.match((await c.raw("get_page_text", { tabId: tab })).text, /alert dialog/);
  assert.match((await act("key", { text: "Enter" })).text, /Accepted/);
  assert.equal(await js("document.getElementById('r').textContent"), "alert ok");
  await c.raw("computer", { action: "left_click", tabId: tab, ref: await ref("Confirmar") });
  await act("key", { text: "Escape" });
  assert.equal(await js("document.getElementById('r').textContent"), "confirm false");
  await c.raw("computer", { action: "left_click", tabId: tab, ref: await ref("Perguntar") });
  await act("type", { text: "Ana" });
  await act("key", { text: "Enter" });
  assert.equal(await js("document.getElementById('r').textContent"), "prompt Ana");
}, { trusted: true });

test("leaving a page with unsaved changes needs force", async () => {
  await go("/unload");
  await act("left_click", { ref: (await c.call("read_page", { tabId: tab })).text.match(/textbox.*\[(ref_\w+)\]/)[1] });
  await act("type", { text: "rascunho" });
  const r = await c.raw("navigate", { url: `${base}/article`, tabId: tab });
  assert.ok(r.error, r.text);
  assert.match(r.text, /unsaved changes/);
  assert.equal(await js("document.getElementById('t').value"), "rascunho");
  assert.match((await go("/article", { force: true })).text, /Navigated to .*article/);
}, { trusted: true });

test("file_upload: input, multiple, drop, limits", async () => {
  await go("/files");
  const out = () => js("document.getElementById('out').textContent");
  const nota = path.join(work, "nota.txt");
  await c.call("file_upload", { tabId: tab, ref: await ref("Anexo file"), paths: [nota] });
  await sleep(100);
  assert.equal(await out(), `one: nota.txt|text/plain|${fs.statSync(nota).size}|conteúdo ação`);
  await c.call("file_upload", { tabId: tab, ref: await ref("Vários file"), paths: [nota, path.join(work, "outra.txt")] });
  await sleep(100);
  assert.match(await out(), /many: nota.txt.* ; outra.txt/);
  await c.call("file_upload", { tabId: tab, ref: await ref("Larga aqui"), paths: [nota] });
  await sleep(100);
  assert.match(await out(), /drop: nota.txt/);
  const big = path.join(work, "grande.txt");
  fs.writeFileSync(big, "x".repeat(3_000_000));
  await c.call("file_upload", { tabId: tab, ref: await ref("Vários file"), paths: [big] });
  await sleep(300);
  assert.match((await js("document.getElementById('out').textContent.slice(0,60)")), /grande.txt\|text\/plain\|3000000/);
  for (const p of ["/etc/hosts", path.join(work, ".env"), "relativo.txt", path.join(work, "nada.txt")]) {
    assert.ok((await c.raw("file_upload", { tabId: tab, ref: "ref_1", paths: [p] })).error, p);
  }
  assert.match((await c.raw("computer", { action: "left_click", tabId: tab, ref: await ref("Anexo file") })).text, /file_upload/);
});

test("file pickers opened by buttons are suppressed and can be answered", async () => {
  await go("/files");
  const r = await act("left_click", { ref: await ref("Escolher ficheiro") });
  assert.match(r.text, /ref_picker/);
  await c.call("file_upload", { tabId: tab, ref: "ref_picker", paths: [path.join(work, "outra.txt")] });
  await sleep(100);
  assert.match(await js("document.getElementById('out').textContent"), /detached: outra.txt\|text\/plain\|4\|dois/);
}, { trusted: true });

test("upload_image by ref and by coordinate", async () => {
  await go("/files");
  const id = /ID: (ss_\w+)/.exec((await act("screenshot")).text)[1];
  await c.call("upload_image", { tabId: tab, imageId: id, ref: await ref("Anexo file"), filename: "ecra.jpg" });
  await sleep(100);
  assert.match(await js("document.getElementById('out').textContent"), /one: ecra.jpg\|image\/jpeg\|\d{4,}/);
  const [x, y] = JSON.parse(await js("const r=document.getElementById('drop').getBoundingClientRect(); JSON.stringify([r.x+50,r.y+40])"));
  await c.call("upload_image", { tabId: tab, imageId: id, coordinate: [x, y] });
  await sleep(100);
  assert.match(await js("document.getElementById('out').textContent"), /drop: image.jpg/);
  assert.ok((await c.raw("upload_image", { tabId: tab, imageId: "ss_nada", coordinate: [1, 1] })).error);
});

test("drag: HTML5, mouse based and text selection", async () => {
  await go("/drag");
  await act("left_click_drag", { start_coordinate: [60, 110], coordinate: [340, 110] });
  assert.equal(await js("document.getElementById('r').textContent"), "largado fruta");
  await act("left_click_drag", { start_coordinate: [60, 250], coordinate: [260, 250] });
  assert.equal(await js("document.getElementById('knob').offsetLeft"), "220");
  if (!lite) {
    const [x, y, w] = JSON.parse(await js("const r=document.getElementById('txt').getBoundingClientRect(); JSON.stringify([r.x,r.y+r.height/2,r.width])"));
    await act("left_click_drag", { start_coordinate: [x + 1, y], coordinate: [x + w - 2, y] });
    assert.match(await js("String(getSelection())"), /seleciona este texto/);
  }
});

test("new tabs opened by a page join the session", async () => {
  await go("/");
  const r = await act("left_click", { ref: await ref("Abrir noutra tab") });
  const t = await c.call("tabs_context_mcp");
  const tabs = JSON.parse(t.text.split("\nNote:")[0]).availableTabs;
  assert.equal(tabs.length, 2, t.text);
  assert.match(r.text + t.text, /A new tab opened/);
  await c.call("tabs_close_mcp", { tabId: tabs.find(x => x.tabId !== tab).tabId });
}, { trusted: true });

test("tabs: create, act in parallel, close", async () => {
  const made = await c.call("tabs_create_mcp");
  const id = Number(/Tab ID: (\d+)/.exec(made.text)[1]);
  const nt = await c.call("navigate", { url: `${base}/article`, newTab: true });
  const id2 = Number(/tabId: (\d+)/.exec(nt.text)[1]);
  const [a, b] = await Promise.all([
    c.call("navigate", { url: `${base}/`, tabId: id }), c.call("get_page_text", { tabId: id2 }),
  ]);
  assert.match(a.text, /Início/);
  assert.match(b.text, /mangas/);
  await c.call("tabs_close_mcp", { tabId: id });
  const left = await c.call("tabs_close_mcp", { tabId: id2 });
  assert.equal(JSON.parse(left.text.split("\n").slice(1).join("\n")).availableTabs.length, 1);
  assert.match((await c.raw("get_page_text", { tabId: id })).text, /not in this session/);
});

test("browser_batch runs in order and stops at the first error", async () => {
  await go("/");
  const field = await ref("Nome field");
  const ok = await c.call("browser_batch", { actions: [
    { name: "computer", input: { action: "left_click", ref: field, tabId: tab } },
    { name: "computer", input: { action: "type", text: "lote", tabId: tab } },
    { name: "computer", input: { action: "screenshot", tabId: tab, scale: 0.3 } },
    { name: "javascript_tool", input: { action: "javascript_exec", text: "document.getElementById('name').value", tabId: tab } },
  ] });
  assert.equal(ok.images.length, 1);
  assert.match(ok.text, /\[4\/4\] javascript_tool\nlote/);
  const bad = await c.raw("browser_batch", { actions: [
    { name: "computer", input: { action: "left_click", ref: "ref_99999", tabId: tab } },
    { name: "navigate", input: { url: `${base}/article`, tabId: tab } },
  ] });
  assert.ok(bad.error);
  assert.match(bad.text, /1 action was not run/);
  assert.equal(await js("document.title"), "Início");
});

test("gif_creator records and exports a valid GIF", async () => {
  await go("/");
  await c.call("gif_creator", { action: "start_recording", tabId: tab });
  await act("left_click", { ref: await ref("manga carrinho") });
  await act("scroll", { scroll_direction: "down" });
  await go("/drag");
  await act("left_click_drag", { start_coordinate: [60, 250], coordinate: [260, 250] });
  assert.match((await c.call("gif_creator", { action: "stop_recording", tabId: tab })).text, /4 frames/);
  const r = await c.call("gif_creator", { action: "export", tabId: tab, download: true, filename: "teste" });
  const file = / to (\/.*\.gif)/.exec(r.text)[1];
  const b = fs.readFileSync(file);
  assert.equal(b.subarray(0, 6).toString(), "GIF89a");
  assert.equal(b.at(-1), 0x3b);
  if (process.env.KEEP_GIF) {
    fs.copyFileSync(file, process.env.KEEP_GIF);
  }
  await c.call("gif_creator", { action: "clear", tabId: tab });
  assert.ok((await c.raw("gif_creator", { action: "export", tabId: tab, download: true })).error);
});

test("resize_window", async () => {
  const r = await c.call("resize_window", { tabId: tab, width: 1000, height: 700 });
  assert.match(r.text, /1000x700/);
  await c.call("resize_window", { tabId: tab, width: 1280, height: 900 });
});

test("sessions are isolated, and browsers can be listed, selected and paired", async () => {
  const d = new Client(zen);
  await d.init();
  assert.match((await d.raw("tabs_context_mcp")).text, /no tabs yet/);
  assert.match((await d.raw("get_page_text", { tabId: tab })).text, /not in this session/);
  const [b] = JSON.parse((await d.call("list_connected_browsers")).text);
  assert.equal(b.inUse, true);
  assert.match((await d.call("select_browser", { deviceId: b.deviceId })).text, /now uses Zen/);
  assert.ok((await d.raw("select_browser", { deviceId: "nada" })).error);
  const p = d.raw("switch_browser");
  assert.match(await answer("Connect"), /Connect Claude to this Zen/);
  assert.match((await p).text, /The user connected Zen/);
  d.close();
});

test("page text cannot reach the agent or the extension", async () => {
  await go("/");
  assert.equal(await js("typeof __zenAgent + typeof browser"), "undefinedundefined");
  assert.equal(await js("navigator.webdriver"), "true"); // set by this harness' BiDi session, not by Zen MCP
});

zenTests({ test, zen, base, other, answer, client: () => c, tab: () => tab, go, js, lite });

test("survives a browser restart without reinstalling", async () => {
  await zen.stop();
  assert.ok((await c.raw("tabs_context_mcp")).error);
  await zen.start();
  await until(() => fs.readdirSync(path.join(zen.mcpHome, "run")).length, "socket after restart");
  const r = await until(async () => {
    const x = await c.raw("navigate", { url: `${base}/article` });
    return x.error ? null : x;
  }, "reconnect");
  assert.match(r.text, /Navigated to .*article/);
});

// ── Run ─────────────────────────────────────────────────────────────────────

let failed = 0;
try {
  await zen.start({ headless: !args.includes("--window") });
  await zen.install(path.join(root, "dist", lite ? "zen-mcp-lite.xpi" : "zen-mcp.xpi"));
  await until(() => fs.readdirSync(path.join(zen.mcpHome, "run")).length, "the extension to connect");
  c = new Client(zen, { cwd: work, roots: [work] });
  await c.init();
  for (const { name, fn, trusted } of tests) {
    const setup = /^asks before the first/.test(name);
    if ((filter && !setup && !new RegExp(filter).test(name)) || (lite && trusted)) {
      continue;
    }
    const t = Date.now();
    try {
      let timer;
      await Promise.race([fn(), new Promise((_, no) => {
        timer = setTimeout(() => no(new Error("test timed out")), 90000);
      })]).finally(() => clearTimeout(timer));
      console.log(`ok    ${name} (${Date.now() - t}ms)`);
    } catch (e) {
      failed++;
      console.log(`FAIL  ${name} (${Date.now() - t}ms)\n      ${String(e.message).slice(0, 900).replace(/\n/g, "\n      ")}\n      ${/run\.mjs:\d+/.exec(e.stack?.split("\n").find(l => l.includes("run.mjs")) ?? "")?.[0] ?? ""}`);
      if (setup) {
        break;
      }
    }
  }
} catch (e) {
  failed++;
  console.log("FAIL  setup:", e.message);
} finally {
  c?.close();
  await zen.stop();
  server.close();
  if (failed) {
    const log = fs.readFileSync(path.join(zen.dir, "zen.log"), "utf8").split("\n")
      .filter(l => /zen-mcp|zenMcp|ZenMcp|JavaScript error/.test(l) && !/rebentou/.test(l));
    console.log(log.slice(0, 20).join("\n"));
  }
  zen.clean();
}
console.log(failed ? `\n${failed} failed` : "\nAll passed");
process.exit(failed ? 1 : 0);

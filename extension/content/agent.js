/**
 * Page agent. Injected on demand into every frame of a tab Claude is using; it
 * lives in the extension's isolated world, so the page cannot see or call it.
 */
"use strict";

if (!globalThis.__zenAgent) {
  globalThis.__zenAgent = (() => {
    const refs = new Map(); // ref -> WeakRef(element)
    const ids = new WeakMap(); // element -> ref
    let next = 1;
    let frameTag = "";

    const INTERACTIVE_ROLES = new Set([
      "button", "link", "textbox", "searchbox", "combobox", "listbox", "option", "checkbox",
      "radio", "switch", "slider", "spinbutton", "tab", "menuitem", "menuitemcheckbox",
      "menuitemradio", "treeitem", "gridcell", "file", "date", "color",
    ]);
    const SKIP = new Set(["script", "style", "noscript", "template", "meta", "link", "head", "title", "br", "wbr"]);
    const TAG_ROLES = {
      a: "link", button: "button", select: "combobox", textarea: "textbox", img: "image",
      h1: "heading", h2: "heading", h3: "heading", h4: "heading", h5: "heading", h6: "heading",
      nav: "navigation", main: "main", header: "banner", footer: "contentinfo", aside: "complementary",
      section: "region", article: "article", form: "form", table: "table", tr: "row", td: "cell",
      th: "columnheader", ul: "list", ol: "list", li: "listitem", dialog: "dialog", details: "group",
      summary: "button", option: "option", label: "label", p: "paragraph", iframe: "iframe",
      video: "video", audio: "audio", canvas: "canvas", progress: "progressbar", meter: "meter",
      fieldset: "group", legend: "legend", hr: "separator", pre: "code", code: "code", svg: "image",
    };
    const INPUT_ROLES = {
      button: "button", submit: "button", reset: "button", image: "button", checkbox: "checkbox",
      radio: "radio", range: "slider", number: "spinbutton", search: "searchbox", file: "file",
      color: "color", date: "date", time: "date", month: "date", week: "date", "datetime-local": "date",
    };

    const clean = s => (s || "").replace(/\s+/g, " ").trim();
    const cut = (s, n = 100) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
    const shadow = el => el.openOrClosedShadowRoot || el.shadowRoot || null;

    function refFor(el) {
      let ref = ids.get(el);
      if (!ref) {
        ref = `ref_${next++}${frameTag}`;
        ids.set(el, ref);
        refs.set(ref, new WeakRef(el));
      }
      return ref;
    }

    function resolve(ref) {
      const el = refs.get(ref)?.deref();
      if (!el || !el.isConnected) {
        throw new Error(
          `Element ${ref} is no longer on the page. Call read_page or find again to get fresh references.`
        );
      }
      return el;
    }

    function roleOf(el) {
      const explicit = el.getAttribute("role");
      if (explicit) {
        return explicit.trim().split(/\s+/)[0];
      }
      const tag = el.localName;
      if (tag === "input") {
        return INPUT_ROLES[el.type] || "textbox";
      }
      if (tag === "a" && !el.hasAttribute("href")) {
        return el.onclick || el.hasAttribute("tabindex") ? "button" : "generic";
      }
      if (tag === "select" && (el.multiple || el.size > 1)) {
        return "listbox";
      }
      if (TAG_ROLES[tag]) {
        return TAG_ROLES[tag];
      }
      if (el.isContentEditable && !el.parentElement?.isContentEditable) {
        return "textbox";
      }
      return "generic";
    }

    const NAME_FROM_CONTENT = new Set([
      "button", "link", "heading", "option", "tab", "menuitem", "menuitemcheckbox", "menuitemradio",
      "checkbox", "radio", "switch", "treeitem", "cell", "gridcell", "columnheader", "rowheader",
      "label", "legend", "paragraph", "listitem", "code",
    ]);

    function ownText(el) {
      let t = "";
      for (const n of el.childNodes) {
        if (n.nodeType === 3) {
          t += n.data;
        }
      }
      return clean(t);
    }

    /** The text of a label, without the options or the text of a field inside it. */
    function labelText(label) {
      const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
      let t = "";
      while (walker.nextNode()) {
        if (!walker.currentNode.parentElement.closest("select, textarea, datalist")) {
          t += walker.currentNode.data;
        }
      }
      return t;
    }

    function nameOf(el, role = roleOf(el)) {
      const by = el.getAttribute("aria-labelledby");
      if (by) {
        const root = el.getRootNode();
        const t = clean(by.split(/\s+/).map(id => root.getElementById?.(id)?.textContent || "").join(" "));
        if (t) {
          return t;
        }
      }
      const aria = clean(el.getAttribute("aria-label"));
      if (aria) {
        return aria;
      }
      const tag = el.localName;
      if (tag === "img" || (tag === "input" && el.type === "image")) {
        return clean(el.alt || el.title);
      }
      if (tag === "input" && /^(button|submit|reset)$/.test(el.type)) {
        return clean(el.value || el.title || el.type);
      }
      if (/^(input|select|textarea|meter|progress)$/.test(tag)) {
        const label = el.labels?.length ? clean([...el.labels].map(labelText).join(" ")) : "";
        return label || clean(el.placeholder || el.title || el.name);
      }
      if (tag === "svg") {
        return clean(el.querySelector("title")?.textContent);
      }
      if (tag === "iframe" || tag === "frame") {
        return clean(el.title || el.name);
      }
      if (NAME_FROM_CONTENT.has(role)) {
        // Block content is listed as children; only name such nodes by their own text.
        const own = /^(paragraph|listitem|cell|gridcell|label|code)$/.test(role) ? ownText(el) : clean(el.textContent);
        if (own) {
          return own;
        }
        const img = el.querySelector?.("img[alt], svg title, [aria-label]");
        if (img) {
          return clean(img.getAttribute("alt") || img.getAttribute("aria-label") || img.textContent);
        }
        return clean(el.title);
      }
      return clean(el.title) || (role === "generic" ? ownText(el) : "");
    }

    function visible(el) {
      if (el.localName === "option") {
        return true;
      }
      if (typeof el.checkVisibility === "function") {
        if (!el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true })) {
          return false;
        }
      }
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }

    function inViewport(el) {
      const r = el.getBoundingClientRect();
      return r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
    }

    function interactive(el, role) {
      if (INTERACTIVE_ROLES.has(role)) {
        return true;
      }
      if (el.isContentEditable && !el.parentElement?.isContentEditable) {
        return true;
      }
      const ti = el.getAttribute("tabindex");
      if (ti !== null && Number(ti) >= 0) {
        return true;
      }
      return el.hasAttribute("onclick");
    }

    function secret(el) {
      return el.localName === "input" && (el.type === "password" || /cc-(number|csc)|one-time-code/.test(el.autocomplete));
    }

    function describe(el, role) {
      const bits = [role];
      const name = nameOf(el, role);
      if (name) {
        bits.push(JSON.stringify(cut(name)));
      }
      bits.push(`[${refFor(el)}]`);
      const tag = el.localName;
      if (role === "heading") {
        const level = el.getAttribute("aria-level") || tag.match(/^h([1-6])$/)?.[1];
        if (level) {
          bits.push(`level=${level}`);
        }
      }
      if (tag === "a" && el.hasAttribute("href")) {
        bits.push(`href=${JSON.stringify(cut(el.getAttribute("href"), 200))}`);
      }
      if (tag === "input") {
        bits.push(`type=${JSON.stringify(el.type)}`);
      }
      if (/^(input|textarea)$/.test(tag)) {
        if (el.placeholder && el.placeholder !== name) {
          bits.push(`placeholder=${JSON.stringify(cut(el.placeholder))}`);
        }
        if (!/^(checkbox|radio|file|button|submit|reset|image)$/.test(el.type) && el.value) {
          bits.push(`value=${secret(el) ? '"[hidden]"' : JSON.stringify(cut(el.value))}`);
        }
      }
      if (tag === "select") {
        bits.push(`value=${JSON.stringify(cut(clean([...el.selectedOptions].map(o => o.textContent).join(", "))))}`);
      }
      if (tag === "option" && el.value !== name) {
        bits.push(`value=${JSON.stringify(cut(el.value))}`);
      }
      if (role === "checkbox" || role === "radio" || role === "switch" || role === "menuitemcheckbox") {
        const on = "checked" in el ? el.checked : el.getAttribute("aria-checked") === "true";
        bits.push(on ? "checked" : "unchecked");
      }
      if ((tag === "option" && el.selected) || el.getAttribute("aria-selected") === "true") {
        bits.push("selected");
      }
      const expanded = el.getAttribute("aria-expanded");
      if (expanded !== null) {
        bits.push(expanded === "true" ? "expanded" : "collapsed");
      }
      if (el.disabled || el.getAttribute("aria-disabled") === "true") {
        bits.push("disabled");
      }
      if (el === el.getRootNode().activeElement) {
        bits.push("focused");
      }
      return bits.join(" ");
    }

    function* children(el) {
      if (el.localName === "slot") {
        const given = el.assignedNodes({ flatten: true });
        if (given.length) {
          yield* given;
          return;
        }
      }
      const root = shadow(el);
      yield* (root || el).childNodes;
    }

    function readPage({ filter = "all", depth = 15, refId = null } = {}) {
      const onlyInteractive = filter === "interactive";
      const lines = [];
      const start = refId ? resolve(refId) : document.body || document.documentElement;
      if (!start) {
        return "";
      }
      const pad = n => " ".repeat(n);

      const walk = (node, indent, level, covered) => {
        if (node.nodeType === 3) {
          const t = clean(node.data);
          if (t && !onlyInteractive && !covered) {
            lines.push(`${pad(indent)}text ${JSON.stringify(cut(t, 300))}`);
          }
          return;
        }
        if (node.nodeType !== 1 || SKIP.has(node.localName)) {
          return;
        }
        const el = node;
        if (el.localName === "zen-mcp-indicator") {
          return;
        }
        const role = roleOf(el);
        const act = interactive(el, role);
        if (onlyInteractive) {
          if (act && visible(el) && (refId || inViewport(el)) && el.localName !== "option") {
            lines.push(describe(el, role));
          }
          if (el.localName === "iframe" || el.localName === "frame") {
            const id = frameId(el);
            if (id) {
              lines.push(`\u0001FRAME:${id}:0\u0001`);
            }
            return;
          }
          for (const c of children(el)) {
            walk(c, 0, level, false);
          }
          return;
        }

        const cs = getComputedStyle(el);
        const hidden = cs.display === "none" || cs.visibility === "hidden" || el.getAttribute("aria-hidden") === "true";
        const name = nameOf(el, role);
        // Plain wrappers add nothing but indentation, so their children move up.
        const show = role !== "generic" || act || el === start;
        let childIndent = indent;
        let childLevel = level;
        if (show) {
          if (level > depth) {
            return;
          }
          lines.push(`${pad(indent)}${describe(el, role)}${hidden ? " hidden" : ""}`);
          childIndent = indent + 1;
          childLevel = level + 1;
        }
        if (el.localName === "iframe" || el.localName === "frame") {
          const id = frameId(el);
          if (id) {
            lines.push(`\u0001FRAME:${id}:${childIndent}\u0001`);
          }
          return;
        }
        if (el.localName === "svg" || role === "image") {
          return;
        }
        const textCovered = show && !!name && NAME_FROM_CONTENT.has(role) && name.length <= 100;
        for (const c of children(el)) {
          walk(c, childIndent, childLevel, textCovered);
        }
      };
      walk(start, 0, 0, false);
      return lines.join("\n");
    }

    function frameId(el) {
      try {
        const id = browser.runtime.getFrameId(el);
        return id > 0 ? id : null;
      } catch (e) {
        return null;
      }
    }

    // ── find ────────────────────────────────────────────────────────────────

    const fold = s => (s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const STOP = new Set(
      "the a an of to for in on with that this is are and or which all any my o os as um uma de do da dos das para por em no na nos nas com que e ou todos todas element elements elemento elementos".split(" ")
    );
    // Words that describe what an element is, mapped to a test for it.
    const KIND = [
      [/^(button|buttons|btn|botao|botoes)$/, (r, el) => r === "button" || el.localName === "button"],
      [/^(link|links|ligacao|ligacoes|hiperligacao|anchor)$/, r => r === "link"],
      [/^(input|field|textbox|campo|box|bar|caixa|barra|textfield|textarea)$/, r => /^(textbox|searchbox|combobox|spinbutton|date|file)$/.test(r)],
      [/^(checkbox|checkboxes)$/, r => r === "checkbox" || r === "switch"],
      [/^(toggle|switch|interruptor)$/, r => r === "switch" || r === "checkbox"],
      [/^(radio)$/, r => r === "radio"],
      [/^(dropdown|select|selector|combobox|picker|lista|seletor)$/, r => r === "combobox" || r === "listbox"],
      [/^(image|images|picture|photo|icon|logo|imagem|imagens|foto|icone|logotipo)$/, r => r === "image"],
      [/^(heading|headings|title|titulo|cabecalho|header)$/, r => r === "heading" || r === "banner"],
      [/^(tab|tabs|separador|aba)$/, r => r === "tab"],
      [/^(menu|menuitem)$/, r => r.startsWith("menu")],
      [/^(file|upload|ficheiro|anexo|attachment)$/, r => r === "file"],
      [/^(slider|range)$/, r => r === "slider"],
      [/^(form|formulario)$/, r => r === "form"],
      [/^(dialog|modal|popup|dialogo)$/, r => r === "dialog"],
      [/^(iframe|frame)$/, r => r === "iframe"],
      [/^(table|tabela)$/, r => r === "table"],
    ];
    const SYNONYMS = [
      ["search", "pesquisa", "pesquisar", "procurar", "procura", "busca", "buscar", "query", "find", "q"],
      ["login", "signin", "log", "sign", "entrar", "iniciar", "sessao", "autenticar", "acesso"],
      ["logout", "signout", "sair", "terminar"],
      ["signup", "register", "registar", "registo", "criar", "join", "subscribe", "subscrever"],
      ["submit", "send", "enviar", "submeter", "confirm", "confirmar", "ok", "done", "concluir"],
      ["cancel", "cancelar", "dismiss", "abort"],
      ["close", "fechar", "x", "×", "✕", "dismiss"],
      ["cart", "basket", "bag", "carrinho", "cesto"],
      ["add", "adicionar", "plus", "novo", "new", "create", "criar"],
      ["delete", "remove", "apagar", "eliminar", "remover", "trash", "lixo"],
      ["edit", "editar", "modify", "alterar", "pencil"],
      ["save", "guardar", "gravar", "store"],
      ["next", "seguinte", "proximo", "continue", "continuar", "forward", "avancar"],
      ["previous", "prev", "anterior", "back", "voltar"],
      ["settings", "definicoes", "preferences", "preferencias", "options", "opcoes", "gear", "configuracoes"],
      ["profile", "perfil", "account", "conta", "avatar", "user", "utilizador"],
      ["email", "e-mail", "mail", "correio"],
      ["password", "palavra-passe", "senha", "passcode"],
      ["name", "nome"],
      ["phone", "telefone", "telemovel", "tel", "mobile"],
      ["buy", "purchase", "comprar", "checkout", "pagar", "pay"],
      ["download", "descarregar", "transferir", "baixar"],
      ["share", "partilhar", "compartilhar"],
      ["menu", "hamburger", "navigation", "nav"],
      ["price", "preco", "cost", "€", "$"],
      ["help", "ajuda", "support", "suporte"],
      ["home", "inicio", "homepage"],
      ["comment", "comentario", "reply", "responder", "message", "mensagem"],
      ["filter", "filtro", "filtrar", "sort", "ordenar"],
    ];

    function allElements(root, out = []) {
      for (const el of root.querySelectorAll("*")) {
        if (SKIP.has(el.localName) || el.localName === "zen-mcp-indicator") {
          continue;
        }
        out.push(el);
        const s = shadow(el);
        if (s) {
          allElements(s, out);
        }
      }
      return out;
    }

    function find({ query }) {
      const words = [...new Set(fold(query).split(/[^\p{L}\p{N}€$×✕-]+/u).filter(w => w && !STOP.has(w)))];
      const phrase = fold(clean(query));
      const kinds = [];
      const terms = [];
      for (const w of words) {
        const kind = KIND.find(([re]) => re.test(w));
        if (kind) {
          kinds.push(kind[1]);
        }
        const group = SYNONYMS.filter(g => g.includes(w)).flat();
        terms.push({ w, alts: new Set(group.filter(g => g !== w)), soft: !!kind });
      }
      const results = [];
      for (const el of allElements(document)) {
        const role = roleOf(el);
        const act = interactive(el, role);
        const own = ownText(el);
        if (role === "generic" && !act && !own) {
          continue;
        }
        const name = fold(nameOf(el, role));
        const attrs = fold(
          [el.id, el.getAttribute("name"), el.getAttribute("class"), el.getAttribute("placeholder"),
           el.getAttribute("title"), el.getAttribute("data-testid"), el.getAttribute("autocomplete"),
           el.localName === "input" ? el.type : "", el.getAttribute("href")].filter(Boolean).join(" ")
        ).replace(/([a-z])-|_/g, "$1 ");
        const nameWords = new Set(name.split(/[^\p{L}\p{N}€$×✕-]+/u));
        const attrWords = new Set(attrs.split(/[^\p{L}\p{N}]+/u));
        let score = 0;
        let hits = 0;
        let hard = 0;
        for (const { w, alts, soft } of terms) {
          if (!soft) {
            hard++;
          }
          let s = 0;
          if (nameWords.has(w)) {
            s = 5;
          } else if (w.length > 2 && name.includes(w)) {
            s = 3.5;
          } else if ([...alts].some(a => nameWords.has(a))) {
            s = 3;
          } else if (attrWords.has(w)) {
            s = 2.5;
          } else if ([...alts].some(a => attrWords.has(a))) {
            s = 2;
          } else if (w.length > 3 && attrs.includes(w)) {
            s = 1.2;
          }
          if (soft) {
            s *= 0.4;
          } else if (s) {
            hits++;
          }
          score += s;
        }
        const kindHit = kinds.some(k => k(role, el));
        if (hard && !hits) {
          continue;
        }
        if (!hard && !kindHit && !score) {
          continue;
        }
        if (kindHit) {
          score += 4;
        } else if (kinds.length) {
          score *= 0.5;
        }
        if (hard) {
          score *= 0.4 + (0.6 * hits) / hard;
        }
        if (phrase.length > 2 && name.includes(phrase)) {
          score += 6;
        }
        if (act) {
          score += 1.5;
        }
        // Containers match through their descendants' text; prefer the tight match.
        if (name.length > 120) {
          score *= 0.5;
        }
        const vis = visible(el);
        if (!vis && el.type !== "file") {
          score *= 0.4;
        }
        if (score > 1) {
          results.push({ el, role, score, vis });
        }
      }
      results.sort((a, b) => b.score - a.score);
      const top = results[0]?.score || 0;
      return results
        .filter(r => r.score >= top * 0.45)
        .slice(0, 60)
        .map(({ el, role, score, vis }) => {
          const r = el.getBoundingClientRect();
          return {
            ref: refFor(el),
            score,
            text: describe(el, role) + (vis ? "" : " (not visible)"),
            tag: el.localName,
            x: r.x + r.width / 2,
            y: r.y + r.height / 2,
          };
        });
    }

    // ── Geometry ────────────────────────────────────────────────────────────

    function info() {
      return {
        width: innerWidth,
        height: innerHeight,
        dpr: devicePixelRatio,
        title: document.title,
        url: location.href,
        scrollX,
        scrollY,
        ready: document.readyState,
        screenX: window.mozInnerScreenX,
        screenY: window.mozInnerScreenY,
      };
    }

    function deepAt(x, y) {
      let el = document.elementFromPoint(x, y);
      for (;;) {
        const inner = el && shadow(el)?.elementFromPoint(x, y);
        if (!inner || inner === el) {
          return el;
        }
        el = inner;
      }
    }

    function contains(a, b) {
      for (let n = b; n; n = n.assignedSlot || n.parentNode || n.host) {
        if (n === a) {
          return true;
        }
      }
      return false;
    }

    /** Scrolls the element into view and returns a clickable point on it. */
    function locate({ ref, scroll = true }) {
      const el = resolve(ref);
      if (scroll) {
        const r = el.getBoundingClientRect();
        const inside = r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth;
        const point = inside && deepAt(r.x + r.width / 2, r.y + r.height / 2);
        if (!inside || !point || !contains(el, point)) {
          el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        }
      }
      // Inline links that wrap have an empty centre, so use the first real box.
      const boxes = [...el.getClientRects()].filter(b => b.width > 0 && b.height > 0);
      const box = boxes[0] || el.getBoundingClientRect();
      if (!box.width || !box.height) {
        throw new Error(`Element ${ref} has no visible area, so it cannot be clicked`);
      }
      const x = Math.min(Math.max(box.x + box.width / 2, 0), innerWidth - 1);
      const y = Math.min(Math.max(box.y + box.height / 2, 0), innerHeight - 1);
      const hit = deepAt(x, y);
      const covered = hit && !contains(el, hit) && !contains(hit, el) ? describe(hit, roleOf(hit)) : null;
      return { x, y, covered, ...kindOf(el) };
    }

    function kindOf(el) {
      const t = el?.closest?.("input, select, option");
      if (t?.localName === "input" && t.type === "file") {
        return { kind: "file", ref: refFor(t) };
      }
      if (t && t.localName !== "input" && !t.closest("select")?.multiple && !(t.closest("select")?.size > 1)) {
        return { kind: "select", ref: refFor(t.closest("select") || t) };
      }
      return { kind: null };
    }

    function at({ x, y }) {
      const el = deepAt(x, y);
      if (!el) {
        return { kind: null };
      }
      return {
        ...kindOf(el),
        draggable: !!el.closest?.("[draggable=true], a[href], img:not([draggable=false])"),
        selected: !!getSelection()?.containsNode?.(el, true) && !getSelection().isCollapsed,
      };
    }

    // ── Changing the page ───────────────────────────────────────────────────

    const fire = (el, type, init = {}) =>
      el.dispatchEvent(new Event(type, { bubbles: true, composed: true, ...init }));

    function setNative(el, value) {
      // React and friends patch the instance setter, so go through the prototype.
      const proto = { input: HTMLInputElement, textarea: HTMLTextAreaElement, select: HTMLSelectElement }[el.localName].prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    }

    function formInput({ ref, value }) {
      let el = resolve(ref);
      if (el.localName === "label" && el.control) {
        el = el.control;
      }
      if (el.disabled) {
        throw new Error(`Element ${ref} is disabled`);
      }
      el.scrollIntoView({ block: "nearest", behavior: "instant" });
      const tag = el.localName;

      if (tag === "select") {
        const wanted = (Array.isArray(value) ? value : [value]).map(String);
        const options = [...el.options];
        const match = w =>
          options.find(o => o.value === w) ||
          options.find(o => clean(o.textContent) === clean(w)) ||
          options.find(o => fold(clean(o.textContent)) === fold(clean(w)));
        const found = wanted.map(match);
        if (found.includes(undefined)) {
          const list = options.slice(0, 50).map(o => JSON.stringify(clean(o.textContent))).join(", ");
          throw new Error(`Option ${JSON.stringify(wanted[found.indexOf(undefined)])} not found. Available: ${list}`);
        }
        if (el.multiple) {
          for (const o of options) {
            o.selected = found.includes(o);
          }
        } else {
          found[0].selected = true;
        }
        fire(el, "input");
        fire(el, "change");
        return `Selected ${found.map(o => JSON.stringify(clean(o.textContent))).join(", ")}`;
      }

      const role = roleOf(el);
      if (/^(checkbox|radio|switch|menuitemcheckbox)$/.test(role)) {
        const want = value === true || value === "true" || value === "on" || value === 1 || value === "checked";
        const state = () => ("checked" in el ? el.checked : el.getAttribute("aria-checked") === "true");
        if (state() !== want) {
          el.click();
        }
        return state() === want
          ? `${role} is now ${want ? "checked" : "unchecked"}`
          : `Clicked the ${role}, but the page kept it ${state() ? "checked" : "unchecked"}`;
      }

      if (tag === "input" && el.type === "file") {
        throw new Error("This is a file input: use file_upload instead");
      }

      if (tag === "input" || tag === "textarea") {
        if (el.readOnly) {
          throw new Error(`Element ${ref} is read-only`);
        }
        const text = value === null || value === undefined ? "" : String(value);
        el.focus({ preventScroll: true });
        setNative(el, text);
        el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertReplacementText", data: text }));
        fire(el, "change");
        if (el.value !== text) {
          return `The field now holds ${JSON.stringify(cut(el.value))}: the page or the field type changed the requested value`;
        }
        return secret(el) ? "Value set" : `Set value to ${JSON.stringify(cut(text))}`;
      }

      if (el.isContentEditable) {
        el.focus({ preventScroll: true });
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        document.execCommand(String(value) ? "insertText" : "delete", false, String(value));
        return `Set content to ${JSON.stringify(cut(clean(el.textContent)))}`;
      }
      const inner = el.querySelector("input:not([type=hidden]), textarea, select, [contenteditable=true]");
      if (inner) {
        return formInput({ ref: refFor(inner), value });
      }
      throw new Error(`Element ${ref} (${role}) is not a form field`);
    }

    function toFiles(files) {
      return files.map(f => {
        const bytes = Uint8Array.from(atob(f.data), c => c.charCodeAt(0));
        // Built in the page's realm so that the page is allowed to read it.
        const w = window.wrappedJSObject || window;
        const parts = typeof cloneInto === "function" ? cloneInto([bytes], w) : [bytes];
        const opts = typeof cloneInto === "function" ? cloneInto({ type: f.mimeType || "" }, w) : { type: f.mimeType || "" };
        const file = new w.File(parts, f.name, opts);
        return typeof XPCNativeWrapper === "function" ? XPCNativeWrapper(file) : file;
      });
    }

    function transfer(files) {
      const dt = new DataTransfer();
      for (const f of toFiles(files)) {
        dt.items.add(f);
      }
      return dt;
    }

    function setFiles({ ref, files }) {
      let el = resolve(ref);
      if (el.localName === "label" && el.control) {
        el = el.control;
      }
      if (el.localName !== "input" || el.type !== "file") {
        const inner = el.querySelector?.("input[type=file]");
        if (!inner) {
          const p = locate({ ref });
          return { drop: { x: p.x, y: p.y } };
        }
        el = inner;
      }
      if (files.length > 1 && !el.multiple) {
        throw new Error("This file input accepts a single file");
      }
      el.files = transfer(files).files;
      fire(el, "input");
      fire(el, "change");
      return `Uploaded ${[...el.files].map(f => `${f.name} (${f.size} bytes)`).join(", ") || files.map(f => f.name).join(", ")}`;
    }

    /** HTML5 drag and drop. Returns false if the page handles dragging itself. */
    async function htmlDrag({ from, to }) {
      const source = deepAt(from.x, from.y);
      const src = source?.closest?.("[draggable=true], a[href], img");
      if (!src) {
        return false;
      }
      const dataTransfer = new DataTransfer();
      const make = (type, p) =>
        new DragEvent(type, {
          bubbles: true, cancelable: type !== "dragend" && type !== "dragleave", composed: true,
          dataTransfer, clientX: p.x, clientY: p.y, view: window,
        });
      src.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, composed: true, clientX: from.x, clientY: from.y, buttons: 1 }));
      if (!src.dispatchEvent(make("dragstart", from))) {
        return false;
      }
      const tick = () => new Promise(r => setTimeout(r, 20));
      await tick();
      let over = null;
      const steps = 8;
      for (let i = 1; i <= steps; i++) {
        const p = { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps };
        const el = deepAt(p.x, p.y);
        src.dispatchEvent(make("drag", p));
        if (el && el !== over) {
          el.dispatchEvent(make("dragenter", p));
          over?.dispatchEvent(make("dragleave", p));
          over = el;
        }
        over?.dispatchEvent(make("dragover", p));
        await tick();
      }
      over?.dispatchEvent(make("drop", to));
      src.dispatchEvent(make("dragend", to));
      return true;
    }

    // ── Reading text ────────────────────────────────────────────────────────

    function pageText() {
      const pick = () => {
        const articles = [...document.querySelectorAll("article, [role=article]")].filter(visible);
        const big = articles.sort((a, b) => b.innerText.length - a.innerText.length)[0];
        if (big && big.innerText.trim().length > 500 && articles.length < 4) {
          return big;
        }
        for (const s of ["main", "[role=main]", "#content", ".content"]) {
          const el = document.querySelector(s);
          if (el && el.innerText.trim().length > 200) {
            return el;
          }
        }
        return document.body || document.documentElement;
      };
      const el = pick();
      return {
        title: document.title,
        url: location.href,
        source: el ? el.localName : "none",
        text: (el?.innerText ?? el?.textContent ?? "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim(),
      };
    }

    // ── Untrusted input, for when the privileged layer is unavailable ───────

    function synthMouse({ type, x, y, button = 0, buttons, clickCount = 1, mods = {} }) {
      const el = deepAt(x, y) || document.documentElement;
      const down = buttons ?? (type === "mousedown" ? [1, 4, 2][button] : 0);
      const init = {
        bubbles: true, cancelable: true, composed: true, view: window, detail: type === "mousemove" ? 0 : clickCount,
        clientX: x, clientY: y, screenX: x, screenY: y, button, buttons: down, ...mods,
      };
      const pointer = { mousemove: "pointermove", mousedown: "pointerdown", mouseup: "pointerup" }[type];
      if (pointer) {
        el.dispatchEvent(new PointerEvent(pointer, { ...init, pointerId: 1, pointerType: "mouse", isPrimary: true }));
      }
      if (type === "mousemove") {
        for (const t of ["pointerover", "mouseover", "mouseenter"]) {
          el.dispatchEvent(new MouseEvent(t, { ...init, bubbles: t !== "mouseenter" }));
        }
      }
      const go = el.dispatchEvent(new MouseEvent(type, init));
      if (type === "mousedown") {
        synthMouse.down = el;
        if (go) {
          const focusable = el.closest("input, textarea, select, button, a[href], [tabindex], [contenteditable=true]");
          if (focusable) {
            focusable.focus({ preventScroll: true });
            const caret = focusable.isContentEditable && document.caretPositionFromPoint?.(x, y);
            if (caret) {
              const inside = contains(focusable, caret.offsetNode);
              getSelection().collapse(inside ? caret.offsetNode : focusable, inside ? caret.offset : 0);
            }
          } else {
            document.activeElement?.blur?.();
          }
        }
      }
      if (type === "mouseup" && button === 0 && synthMouse.down) {
        let common = synthMouse.down;
        while (common && !contains(common, el)) {
          common = common.parentElement;
        }
        common?.dispatchEvent(new MouseEvent("click", init));
        if (clickCount === 2) {
          common?.dispatchEvent(new MouseEvent("dblclick", init));
          getSelection()?.modify?.("move", "backward", "word");
          getSelection()?.modify?.("extend", "forward", "word");
        }
        if (clickCount === 3 && common) {
          if ("select" in common) {
            common.select();
          } else {
            getSelection()?.selectAllChildren(common);
          }
        }
      }
      return true;
    }

    function synthInsert({ text }) {
      if (!document.execCommand("insertText", false, text)) {
        const el = document.activeElement;
        if (el && /^(input|textarea)$/.test(el.localName)) {
          const s = el.selectionStart ?? el.value.length;
          setNative(el, el.value.slice(0, s) + text + el.value.slice(el.selectionEnd ?? s));
          fire(el, "input");
        }
      }
      return true;
    }

    function synthKeys({ keys }) {
      for (const k of keys) {
        const el = document.activeElement || document.body;
        const init = { key: k.key, code: k.code, bubbles: true, cancelable: true, composed: true, ...k.mods };
        const go = el.dispatchEvent(new KeyboardEvent("keydown", init));
        const mod = k.mods?.metaKey || k.mods?.ctrlKey;
        if (go) {
          if (k.printable && !mod) {
            synthInsert({ text: k.key });
          } else if (mod && k.key.toLowerCase() === "a") {
            document.execCommand("selectAll");
          } else if (k.key === "Backspace") {
            document.execCommand("delete");
          } else if (k.key === "Delete") {
            document.execCommand("forwardDelete");
          } else if (k.key === "Enter") {
            if (el.localName === "textarea" || el.isContentEditable) {
              document.execCommand(el.isContentEditable ? "insertParagraph" : "insertText", false, "\n");
            } else if (el.form && el.localName === "input") {
              el.form.requestSubmit();
            } else if (/^(a|button|summary)$/.test(el.localName)) {
              el.click();
            }
          } else if (k.key === "Tab") {
            const all = allElements(document).filter(
              e => e.tabIndex >= 0 && !e.disabled && visible(e) && e.matches("a[href], button, input, select, textarea, [tabindex], [contenteditable=true]")
            );
            const i = all.indexOf(el);
            all[(i + (k.mods?.shiftKey ? -1 : 1) + all.length) % all.length]?.focus();
          }
        }
        (document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keyup", init));
      }
      return true;
    }

    function scrollState({ x, y }) {
      const out = [scrollX, scrollY];
      for (let n = deepAt(x, y); n; n = n.assignedSlot || n.parentNode || n.host) {
        if (n.nodeType === 1) {
          out.push(n.scrollLeft, n.scrollTop);
        }
      }
      return out.join();
    }

    function scrollBy({ x, y, dx, dy }) {
      for (let n = deepAt(x, y); n; n = n.assignedSlot || n.parentNode || n.host) {
        if (n.nodeType !== 1) {
          continue;
        }
        const cs = getComputedStyle(n);
        const canY = dy && n.scrollHeight > n.clientHeight && /(auto|scroll|overlay)/.test(cs.overflowY);
        const canX = dx && n.scrollWidth > n.clientWidth && /(auto|scroll|overlay)/.test(cs.overflowX);
        if (canY || canX) {
          const before = [n.scrollLeft, n.scrollTop].join();
          n.scrollBy({ left: dx, top: dy, behavior: "instant" });
          if ([n.scrollLeft, n.scrollTop].join() !== before) {
            return true;
          }
        }
      }
      const before = [scrollX, scrollY].join();
      window.scrollBy({ left: dx, top: dy, behavior: "instant" });
      return [scrollX, scrollY].join() !== before;
    }

    // ── Misc ────────────────────────────────────────────────────────────────

    let indicator = null;
    function showIndicator({ on }) {
      if (on && !indicator?.isConnected) {
        indicator = document.createElement("zen-mcp-indicator");
        indicator.setAttribute("aria-hidden", "true");
        const root = indicator.attachShadow({ mode: "closed" });
        const box = document.createElement("div");
        box.style.cssText =
          "position:fixed;inset:0;z-index:2147483647;pointer-events:none;box-shadow:inset 0 0 0 2px rgba(247,111,83,.75),inset 0 0 18px rgba(247,111,83,.35);";
        root.append(box);
        indicator.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
        document.documentElement.append(indicator);
      } else if (!on && indicator) {
        indicator.remove();
        indicator = null;
      }
      return true;
    }

    /** Lets navigation go ahead without the "Leave site?" prompt. */
    function dropUnloadGuard() {
      window.addEventListener("beforeunload", e => e.stopImmediatePropagation(), { capture: true });
      return true;
    }

    const api = {
      readPage, find, info, locate, at, formInput, setFiles, htmlDrag, pageText, synthMouse,
      synthKeys, synthInsert, scrollState, scrollBy, showIndicator, dropUnloadGuard,
      scrollTo({ ref }) {
        resolve(ref).scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        return true;
      },
    };
    return {
      setFrame(id) {
        frameTag = id ? `f${id}` : "";
      },
      async run(name, args) {
        try {
          return { ok: await api[name](args || {}) };
        } catch (e) {
          return { error: e?.message || String(e) };
        }
      },
    };
  })();
}

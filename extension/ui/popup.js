"use strict";
const $ = id => document.getElementById(id);
const send = (type, data = {}) => browser.runtime.sendMessage({ type, ...data });

function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
}

const action = (label, fn, cls = "small") =>
  el("button", { textContent: label, className: cls, onclick: async () => { await fn(); render(); } });

async function render() {
  const s = await send("state");
  $("status").textContent = s.status.connected ? "Ligado" : "Desligado";
  $("status").className = s.status.connected ? "ok" : "bad";
  const hint = !s.status.connected
    ? `O processo auxiliar não responde${s.status.error ? ` (${s.status.error})` : ""}. Volta a correr o instalador do Zen MCP.`
    : s.trusted ? "" : "Modo simples: os cliques e as teclas são simulados pela página, e alguns sites ignoram-nos.";
  $("hint").textContent = hint;
  $("hint").hidden = !hint;

  const live = s.sessions.filter(x => x.connected);
  $("share").replaceChildren();
  if (s.tab && live.length && /^https?:/.test(s.tab.url)) {
    const card = el("div", { className: "card" }, el("div", { textContent: s.tab.session ? "O Claude tem acesso a esta tab" : "O Claude não vê esta tab" }));
    const row = el("div", { className: "row", style: "margin-top:7px;justify-content:flex-start;flex-wrap:wrap" });
    if (s.tab.session) {
      row.append(action("Retirar acesso", () => send("unshare", { tabId: s.tab.id })));
    } else {
      for (const x of live) {
        row.append(action(live.length > 1 ? `Partilhar com ${x.label} #${x.number}` : "Partilhar esta tab", () => send("share", { sessionId: x.id, tabId: s.tab.id })));
      }
    }
    card.append(row);
    $("share").append(card);
  }

  $("sessions").replaceChildren(
    ...(live.length ? live.map(x => el("div", { className: "card" },
      el("div", { className: "row" },
        el("strong", { textContent: `${x.label} #${x.number}` }),
        x.stopped
          ? action("Retomar", () => send("stop", { sessionId: x.id, stopped: false }))
          : action("Parar", () => send("stop", { sessionId: x.id, stopped: true }))),
      ...(x.tabs.length ? x.tabs.map(t => el("div", { className: "tab", textContent: t.title || t.url, title: t.url })) : [el("div", { className: "tab", textContent: "Sem tabs" })])
    )) : [el("p", { className: "muted", textContent: "Nenhuma sessão do Claude está a usar o Zen." })])
  );

  $("areasBox").hidden = !s.settings.areas.length;
  $("areas").replaceChildren(...s.settings.areas.map(a => el("div", { className: "card row" },
    el("span", { textContent: `Pode ${s.areas[a]}` }),
    action("Remover", () => send("settings", { areas: s.settings.areas.filter(x => x !== a) })))));

  $("ask").checked = s.settings.ask;
  const site = (host, list, state) => el("div", { className: "card row" },
    el("span", { className: "host", textContent: host }),
    el("span", { className: "row" }, el("span", { className: list === "allowed" ? "ok" : "bad", textContent: state }),
      action("Remover", () => send("settings", { [list]: s.settings[list].filter(h => h !== host) }))));
  $("sites").replaceChildren(
    ...s.settings.allowed.map(h => site(h, "allowed", "Permitido")),
    ...s.settings.blocked.map(h => site(h, "blocked", "Bloqueado"))
  );
}

$("ask").onchange = () => send("settings", { ask: $("ask").checked });
render();

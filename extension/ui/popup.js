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
  $("status").textContent = s.status.connected ? "Connected" : "Disconnected";
  $("status").className = s.status.connected ? "ok" : "bad";
  const hint = !s.status.connected
    ? `The helper process is not responding${s.status.error ? ` (${s.status.error})` : ""}. Run the Zen MCP installer again.`
    : s.trusted ? "" : "Basic mode: clicks and keys are simulated by the page, and some sites ignore them.";
  $("hint").textContent = hint;
  $("hint").hidden = !hint;

  const live = s.sessions.filter(x => x.connected);
  $("share").replaceChildren();
  if (s.tab && live.length && /^https?:/.test(s.tab.url)) {
    const card = el("div", { className: "card" }, el("div", { textContent: s.tab.session ? "Claude has access to this tab" : "Claude cannot see this tab" }));
    const row = el("div", { className: "row", style: "margin-top:7px;justify-content:flex-start;flex-wrap:wrap" });
    if (s.tab.session) {
      row.append(action("Remove access", () => send("unshare", { tabId: s.tab.id })));
    } else {
      for (const x of live) {
        row.append(action(live.length > 1 ? `Share with ${x.label} #${x.number}` : "Share this tab", () => send("share", { sessionId: x.id, tabId: s.tab.id })));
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
          ? action("Resume", () => send("stop", { sessionId: x.id, stopped: false }))
          : action("Stop", () => send("stop", { sessionId: x.id, stopped: true }))),
      ...(x.tabs.length ? x.tabs.map(t => el("div", { className: "tab", textContent: t.title || t.url, title: t.url })) : [el("div", { className: "tab", textContent: "No tabs" })])
    )) : [el("p", { className: "muted", textContent: "No Claude session is using Zen." })])
  );

  $("areasBox").hidden = !s.settings.areas.length;
  $("areas").replaceChildren(...s.settings.areas.map(a => el("div", { className: "card row" },
    el("span", { textContent: `Can ${s.areas[a]}` }),
    action("Remove", () => send("settings", { areas: s.settings.areas.filter(x => x !== a) })))));

  $("ask").checked = s.settings.ask;
  const site = (host, list, state) => el("div", { className: "card row" },
    el("span", { className: "host", textContent: host }),
    el("span", { className: "row" }, el("span", { className: list === "allowed" ? "ok" : "bad", textContent: state }),
      action("Remove", () => send("settings", { [list]: s.settings[list].filter(h => h !== host) }))));
  $("sites").replaceChildren(
    ...s.settings.allowed.map(h => site(h, "allowed", "Allowed")),
    ...s.settings.blocked.map(h => site(h, "blocked", "Blocked"))
  );
}

$("ask").onchange = () => send("settings", { ask: $("ask").checked });
render();

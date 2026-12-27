"use strict";
const $ = id => document.getElementById(id);
const id = new URLSearchParams(location.search).get("id");
const answer = value => browser.runtime.sendMessage({ type: "answer", id, value });

function button(label, value, primary) {
  const b = document.createElement("button");
  b.textContent = label;
  b.className = primary ? "primary" : "";
  b.onclick = () => answer(typeof value === "function" ? value() : value);
  $("actions").append(b);
  return b;
}

(async () => {
  const data = await browser.runtime.sendMessage({ type: "prompt", id });
  if (!data) {
    window.close();
    return;
  }
  if (data.kind === "pair") {
    $("title").textContent = "Ligar o Claude a este Zen?";
    $("body").textContent = `A sessão "${data.session}" quer usar este browser.`;
    $("nameRow").hidden = false;
    $("name").value = data.name;
    button("Ligar", () => ({ accept: true, name: $("name").value.trim() }), true);
    button("Agora não", { accept: false });
  } else if (data.kind === "area") {
    $("title").textContent = "Dar ao Claude acesso a mais do Zen?";
    const what = document.createElement("strong");
    what.textContent = data.what;
    $("body").append("A sessão ", `"${data.session}"`, " quer ", what, ".");
    button("Permitir nesta sessão", "once", true);
    button("Permitir sempre", "always");
    button("Recusar", "deny");
  } else if (data.kind === "confirm") {
    $("title").textContent = data.title;
    $("body").textContent = data.text;
    $("body").className = "detail";
    button(data.yes, true);
    button("Cancelar", false, true).focus();
  } else {
    $("title").textContent = "Deixar o Claude agir neste site?";
    const host = document.createElement("span");
    host.className = "host";
    host.textContent = data.host;
    $("body").append("A sessão ", `"${data.session}"`, " quer ler e usar ", host, " com as tuas sessões iniciadas.");
    button("Permitir nesta sessão", "once", true);
    button("Permitir sempre", "always");
    button("Recusar", "deny");
  }
})();

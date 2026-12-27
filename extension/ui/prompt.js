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
    $("title").textContent = "Connect Claude to this Zen?";
    $("body").textContent = `The session "${data.session}" wants to use this browser.`;
    $("nameRow").hidden = false;
    $("name").value = data.name;
    button("Connect", () => ({ accept: true, name: $("name").value.trim() }), true);
    button("Not now", { accept: false });
  } else if (data.kind === "area") {
    $("title").textContent = "Give Claude access to more of Zen?";
    const what = document.createElement("strong");
    what.textContent = data.what;
    $("body").append("The session ", `"${data.session}"`, " wants to ", what, ".");
    button("Allow for this session", "once", true);
    button("Always allow", "always");
    button("Deny", "deny");
  } else if (data.kind === "confirm") {
    $("title").textContent = data.title;
    $("body").textContent = data.text;
    $("body").className = "detail";
    button(data.yes, true);
    button("Cancel", false, true).focus();
  } else {
    $("title").textContent = "Let Claude act on this site?";
    const host = document.createElement("span");
    host.className = "host";
    host.textContent = data.host;
    $("body").append("The session ", `"${data.session}"`, " wants to read and use ", host, " with your signed-in accounts.");
    button("Allow for this session", "once", true);
    button("Always allow", "always");
    button("Deny", "deny");
  }
})();

export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const text = t => ({ type: "text", text: t });

export class ToolError extends Error {}

export function timeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new ToolError(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Runs tasks one after another per key, so parallel calls on a tab don't interleave. */
const chains = new Map();
export function serial(key, task) {
  const run = (chains.get(key) || Promise.resolve()).then(task, task);
  const tail = run.catch(() => {});
  chains.set(key, tail);
  tail.then(() => chains.get(key) === tail && chains.delete(key));
  return run;
}

export function hostOf(url) {
  try {
    const u = new URL(url);
    return u.protocol === "file:" ? "file://" : u.host;
  } catch {
    return "";
  }
}

export const isBlank = url => !url || /^about:(blank|newtab|home|privatebrowsing)\b/.test(url);

const SECRET_PARAM = /^(.*[_-])?(token|key|secret|password|passwd|pwd|auth|authorization|code|signature|sig|session|sessionid|sid|jwt|credential|otp|assertion)$/i;

/** Hides credential-looking values in a URL's query string and fragment. */
export function redactUrl(raw) {
  if (raw.startsWith("data:")) {
    return raw.length > 80 ? `${raw.slice(0, 80)}…` : raw;
  }
  return raw
    .replace(/([?&#;])([^=&#;]+)=([^&#;]*)/g, (all, sep, name, value) =>
      value && SECRET_PARAM.test(name) ? `${sep}${name}=REDACTED` : all
    )
    .replace(/\/\/[^/@]*:[^/@]*@/, "//REDACTED@");
}

export function redactValue(value, code) {
  if (/\bcookie\b/i.test(code) && /^[^=;\s{["]+=[^;]*(;\s*[^=;]+=[^;]*)*$/.test(value.trim())) {
    return "[BLOCKED: cookie data]";
  }
  return value
    .replace(/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, "[BLOCKED: JWT]")
    .replace(
      /("(?:[^"]*[_-])?(?:password|passwd|secret|token|api_?key|authorization|access_?token|refresh_?token|session_?id|csrf\w*)"\s*:\s*)"[^"]+"/gi,
      '$1"[BLOCKED: sensitive value]"'
    );
}

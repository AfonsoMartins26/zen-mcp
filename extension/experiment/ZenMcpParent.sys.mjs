/**
 * Relays messages pushed by the child actor to whoever set `sink`. The sender is
 * a web content process, so nothing it says is trusted: only known messages get
 * through, rebuilt field by field.
 */
const text = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");

const CLEAN = {
  console: d => ({
    level: text(d?.level, 20),
    text: text(d?.text, 20000),
    source: text(d?.source, 2000),
    time: Number.isFinite(d?.time) && Math.abs(d.time) < 8e15 ? d.time : Date.now(),
  }),
  picker: d => ({ multiple: d?.multiple === true }),
};

export class ZenMcpParent extends JSWindowActorParent {
  static sink = null;

  receiveMessage({ name, data }) {
    if (Object.hasOwn(CLEAN, name)) {
      ZenMcpParent.sink?.(this.browsingContext, name, CLEAN[name](data));
    }
  }
}

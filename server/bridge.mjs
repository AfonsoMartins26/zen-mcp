/** Finds running Zen browsers and sends them requests. */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

export const HOME = process.env.ZEN_MCP_HOME || path.join(os.homedir(), ".zen-mcp");
const RUN = path.join(HOME, "run");

class Connection {
  constructor(socket, info) {
    this.socket = socket;
    this.info = info;
    this.waiting = new Map();
    this.open = true;
  }

  static dial(file) {
    return new Promise((resolve, reject) => {
      const socket = net.connect(file);
      socket.setEncoding("utf8");
      const timer = setTimeout(() => socket.destroy(new Error("no answer")), 3000);
      let conn = null;
      let buffer = "";
      socket.on("connect", () => socket.write('{"type":"hello"}\n'));
      socket.on("data", data => {
        buffer += data;
        let end;
        while ((end = buffer.indexOf("\n")) >= 0) {
          const msg = JSON.parse(buffer.slice(0, end));
          buffer = buffer.slice(end + 1);
          if (msg.type === "hello") {
            clearTimeout(timer);
            conn = new Connection(socket, msg);
            resolve(conn);
          } else {
            conn?.settle(msg);
          }
        }
      });
      const fail = e => {
        clearTimeout(timer);
        conn?.lost();
        reject(e || new Error("closed"));
      };
      socket.on("error", fail);
      socket.on("close", () => fail());
    });
  }

  settle(msg) {
    const w = this.waiting.get(msg.id);
    if (w) {
      this.waiting.delete(msg.id);
      clearTimeout(w.timer);
      w.resolve(msg);
    }
  }

  lost() {
    this.open = false;
    for (const w of this.waiting.values()) {
      clearTimeout(w.timer);
      w.resolve({ error: "The connection to Zen was lost. The browser may have been closed." });
    }
    this.waiting.clear();
  }

  request(session, label, method, params, ms = 180000) {
    const id = randomUUID();
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        resolve({ error: `Zen did not answer within ${ms / 1000}s` });
      }, ms);
      this.waiting.set(id, { resolve, timer });
      this.socket.write(`${JSON.stringify({ type: "request", id, session, label, method, params })}\n`);
    });
  }

  close() {
    this.socket.destroy();
  }
}

export class Bridge {
  constructor() {
    this.session = randomUUID();
    this.label = "Claude";
    this.chosen = null; // deviceId
    this.current = null;
  }

  /** Opens a connection to each running browser. The caller closes the spare ones. */
  async #scan() {
    let files = [];
    try {
      files = fs.readdirSync(RUN).filter(f => f.endsWith(".sock"));
    } catch {}
    const found = await Promise.all(files.map(f => Connection.dial(path.join(RUN, f)).catch(() => null)));
    return found.filter(Boolean);
  }

  async connection() {
    if (this.current?.open) {
      return this.current;
    }
    const all = await this.#scan();
    let pick = null;
    if (this.chosen) {
      pick = all.find(c => c.info.deviceId === this.chosen);
    } else if (all.length === 1) {
      [pick] = all;
    }
    for (const c of all) {
      if (c !== pick) {
        c.close();
      }
    }
    if (pick) {
      this.current = pick;
      return pick;
    }
    if (this.chosen) {
      throw new Error("The chosen Zen browser is no longer running. Call list_connected_browsers to see what is available.");
    }
    if (all.length > 1) {
      const names = all.map(c => `${c.info.name} (${c.info.deviceId})`).join(", ");
      throw new Error(`Several Zen browsers are running: ${names}. Ask the user which one to use, then call select_browser.`);
    }
    throw new Error(
      "No Zen browser is connected. Check that Zen is open and that the Zen MCP extension is installed and enabled (its toolbar button should say \"Connected\"). To diagnose, the user can run: node ~/.zen-mcp/app/scripts/install.mjs doctor"
    );
  }

  async call(method, params) {
    const conn = await this.connection();
    return conn.request(this.session, this.label, method, params);
  }

  async list() {
    const all = await this.#scan();
    const out = all.map(({ info }) => ({
      deviceId: info.deviceId, name: info.name, osPlatform: info.os, isLocal: true, onThisComputer: true,
      extensionVersion: info.version, trustedInput: info.trustedInput,
      inUse: this.current?.open === true && this.current.info.deviceId === info.deviceId,
    }));
    all.forEach(c => c.close());
    return out;
  }

  #use(conn) {
    if (this.current !== conn) {
      this.current?.close();
    }
    this.current = conn;
    this.chosen = conn.info.deviceId;
  }

  async select(deviceId) {
    if (this.current?.open && this.current.info.deviceId === deviceId) {
      this.chosen = deviceId;
      return this.current.info;
    }
    const all = await this.#scan();
    const pick = all.find(c => c.info.deviceId === deviceId);
    all.forEach(c => c !== pick && c.close());
    if (!pick) {
      throw new Error(`No running Zen browser has deviceId ${deviceId}. Call list_connected_browsers.`);
    }
    this.#use(pick);
    return pick.info;
  }

  /** Asks every browser; the first one where the user accepts wins. */
  async pair() {
    const all = await this.#scan();
    if (!all.length) {
      throw new Error("No Zen browser is connected.");
    }
    const winner = await new Promise(resolve => {
      let left = all.length;
      for (const c of all) {
        c.request(randomUUID(), this.label, "pair", {}, 122000).then(res => {
          if (res.result?.accepted) {
            c.info.name = res.result.name;
            resolve(c);
          } else if (--left === 0) {
            resolve(null);
          }
        });
      }
    });
    all.forEach(c => c !== winner && c.close());
    if (!winner) {
      throw new Error("The user did not accept the connection in any Zen browser.");
    }
    this.#use(winner);
    return winner.info;
  }
}

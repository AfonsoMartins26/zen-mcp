/**
 * Native messaging host. Zen starts it and talks to it over stdio; Claude's MCP
 * servers reach it through a Unix socket that only this user can open.
 */
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const HOME = process.env.ZEN_MCP_HOME || path.join(os.homedir(), ".zen-mcp");
const RUN = path.join(HOME, "run");
const CHUNK = 700_000; // the browser rejects single messages over 1 MB

let hello = null;
let server = null;
let socketPath = null;
const clients = new Map(); // number -> {socket, session, label}
let nextClient = 1;

// ── Browser side ────────────────────────────────────────────────────────────

function writeNative(obj) {
  const body = Buffer.from(JSON.stringify(obj));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([head, body]));
}

let chunkKey = 0;
function toBrowser(obj) {
  const json = JSON.stringify(obj);
  if (Buffer.byteLength(json) < CHUNK) {
    writeNative(obj);
    return;
  }
  const key = ++chunkKey;
  // Escaping can at worst grow a slice a few times, so keep slices small.
  const size = 150_000;
  for (let i = 0, index = 0; i < json.length; i += size, index++) {
    writeNative({ type: "chunk", key, index, last: i + size >= json.length, data: json.slice(i, i + size) });
  }
}

let input = [];
let inputSize = 0;
process.stdin.on("data", chunk => {
  input.push(chunk);
  inputSize += chunk.length;
  while (inputSize >= 4) {
    let buf = input.length === 1 ? input[0] : Buffer.concat(input);
    const len = buf.readUInt32LE(0);
    if (inputSize < 4 + len) {
      input = [buf];
      return;
    }
    const msg = JSON.parse(buf.subarray(4, 4 + len).toString("utf8"));
    buf = buf.subarray(4 + len);
    input = [buf];
    inputSize = buf.length;
    fromBrowser(msg);
  }
});
process.stdin.on("end", quit);

function fromBrowser(msg) {
  if (msg.type === "hello") {
    hello = msg;
    if (!server) {
      listen();
    }
    return;
  }
  if (msg.type === "response") {
    const cut = msg.id.indexOf(":");
    const client = clients.get(Number(msg.id.slice(0, cut)));
    client?.socket.write(`${JSON.stringify({ ...msg, id: msg.id.slice(cut + 1) })}\n`);
  }
}

// ── Claude side ─────────────────────────────────────────────────────────────

const inUse = p =>
  new Promise(resolve => {
    const s = net.connect(p);
    s.on("connect", () => {
      s.destroy();
      resolve(true);
    });
    s.on("error", () => resolve(false));
  });

async function listen() {
  server = net.createServer(onClient);
  fs.mkdirSync(RUN, { recursive: true, mode: 0o700 });
  fs.chmodSync(RUN, 0o700);
  const id = hello.deviceId.replace(/[^\w-]/g, "").slice(0, 8);
  socketPath = path.join(RUN, `${id}.sock`);
  if (fs.existsSync(socketPath)) {
    if (await inUse(socketPath)) {
      // A copied profile shares its id with the original one.
      socketPath = path.join(RUN, `${id}-${process.pid}.sock`);
    } else {
      fs.rmSync(socketPath, { force: true });
    }
  }
  server.listen(socketPath, () => {
    fs.chmodSync(socketPath, 0o600);
    toBrowser({ type: "ready" });
  });
  server.on("error", e => {
    process.stderr.write(`zen-mcp host: ${e.message}\n`);
    quit();
  });
}

function onClient(socket) {
  const number = nextClient++;
  const client = { socket, session: null, label: null };
  clients.set(number, client);
  socket.setEncoding("utf8");
  let buffer = "";
  socket.on("data", data => {
    buffer += data;
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (!line) {
        continue;
      }
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        socket.destroy();
        return;
      }
      if (msg.type === "hello") {
        const { type, ...info } = hello;
        socket.write(`${JSON.stringify({ type: "hello", ...info, pid: process.pid })}\n`);
      } else if (msg.type === "request") {
        client.session = msg.session;
        toBrowser({ ...msg, id: `${number}:${msg.id}` });
      }
    }
  });
  const gone = () => {
    if (!clients.delete(number) || !client.session) {
      return;
    }
    if (![...clients.values()].some(c => c.session === client.session)) {
      toBrowser({ type: "gone", session: client.session });
    }
  };
  socket.on("close", gone);
  socket.on("error", gone);
}

function quit() {
  if (socketPath) {
    fs.rmSync(socketPath, { force: true });
  }
  process.exit(0);
}
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) {
  process.on(sig, quit);
}

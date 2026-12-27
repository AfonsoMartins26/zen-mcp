#!/usr/bin/env python3
"""Native messaging host. Zen starts it and talks to it over stdio; Claude's MCP
servers reach it through a Unix socket that only this user can open."""
import asyncio
import os
import re
import signal
import struct
import sys
import threading
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "server"))
import wire  # noqa: E402

RUN = Path(os.environ.get("ZEN_MCP_HOME") or Path.home() / ".zen-mcp") / "run"
LINE = 1 << 30  # an upload arrives as one very long line
MESSAGE = 700_000  # bytes: the browser rejects single messages over 1 MB
SLICE = 150_000  # characters: escaping can grow a slice a few times, so keep it small


class Client:
    """One connection of an MCP server."""

    def __init__(self, writer):
        self.writer = writer
        self.session = None


class Host:
    def __init__(self):
        self.hello = None
        self.server = None
        self.path = None
        self.clients = {}  # number -> Client
        self.next_client = 1
        self.chunks = 0

    # ── Browser side ────────────────────────────────────────────────────────

    def write(self, obj):
        body = wire.encode(obj)
        try:
            sys.stdout.buffer.write(struct.pack("<I", len(body)) + body)
            sys.stdout.buffer.flush()
        except BrokenPipeError:
            self.quit()

    def to_browser(self, obj):
        if len(wire.encode(obj)) < MESSAGE:
            self.write(obj)
            return
        self.chunks += 1
        whole = wire.text(obj)
        starts = range(0, len(whole), SLICE)
        for index, at in enumerate(starts):
            self.write({
                "type": "chunk", "key": self.chunks, "index": index, "last": index == len(starts) - 1,
                "data": whole[at:at + SLICE],
            })

    def from_browser(self, msg):
        if msg["type"] == "hello":
            self.hello = msg
            if not self.server:
                self.server = asyncio.ensure_future(self.listen())
        elif msg["type"] == "response":
            number, _, key = msg["id"].partition(":")
            client = self.clients.get(int(number))
            if client:
                client.writer.write(wire.encode({**msg, "id": key}) + b"\n")

    # ── Claude side ─────────────────────────────────────────────────────────

    async def listen(self):
        try:
            RUN.mkdir(parents=True, exist_ok=True, mode=0o700)
            RUN.chmod(0o700)
            name = re.sub(r"[^\w-]", "", self.hello["deviceId"], flags=re.ASCII)[:8]
            path = RUN / f"{name}.sock"
            if path.exists():
                if await in_use(path):
                    # A copied profile shares its id with the original one.
                    path = RUN / f"{name}-{os.getpid()}.sock"
                else:
                    path.unlink()
            self.path = path
            self.server = await asyncio.start_unix_server(self.on_client, str(path), limit=LINE)
            path.chmod(0o600)
        except OSError as e:
            print(f"zen-mcp host: {e}", file=sys.stderr)
            self.quit()
        self.to_browser({"type": "ready"})

    async def on_client(self, reader, writer):
        number = self.next_client
        self.next_client += 1
        client = self.clients[number] = Client(writer)
        try:
            while True:
                line = await reader.readline()
                if not line.endswith(b"\n"):
                    break
                if not line.strip():
                    continue
                msg = wire.decode(line)
                if msg["type"] == "hello":
                    writer.write(wire.encode({**self.hello, "type": "hello", "pid": os.getpid()}) + b"\n")
                elif msg["type"] == "request":
                    client.session = msg["session"]
                    self.to_browser({**msg, "id": f"{number}:{msg['id']}"})
        except (OSError, ValueError, KeyError, TypeError):
            pass  # whoever it was does not speak this protocol, or left
        finally:
            del self.clients[number]
            writer.transport.abort()
            if client.session and all(c.session != client.session for c in self.clients.values()):
                self.to_browser({"type": "gone", "session": client.session})

    def quit(self):
        if self.path:
            try:
                self.path.unlink()
            except OSError:
                pass
        os._exit(0)


async def in_use(path):
    try:
        _, writer = await asyncio.open_unix_connection(str(path))
    except OSError:
        return False
    writer.close()
    return True


async def main():
    host = Host()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        loop.add_signal_handler(sig, host.quit)

    def read():
        stdin = sys.stdin.buffer
        while True:
            head = stdin.read(4)
            if len(head) < 4:
                break
            size = struct.unpack("<I", head)[0]
            body = stdin.read(size)
            if len(body) < size:
                break
            loop.call_soon_threadsafe(host.from_browser, wire.decode(body))
        loop.call_soon_threadsafe(host.quit)

    threading.Thread(target=read, daemon=True).start()
    await loop.create_future()


if __name__ == "__main__":
    asyncio.run(main())

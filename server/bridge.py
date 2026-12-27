"""Finds running Zen browsers and sends them requests."""
import asyncio
import os
import uuid
from pathlib import Path

import wire

HOME = Path(os.environ.get("ZEN_MCP_HOME") or Path.home() / ".zen-mcp")
RUN = HOME / "run"
LINE = 1 << 30  # a screenshot arrives as one very long line

NOT_CONNECTED = (
    "No Zen browser is connected. Check that Zen is open and that the Zen MCP extension is installed and enabled "
    '(its toolbar button should say "Connected"). To diagnose, the user can run: '
    "node ~/.zen-mcp/app/scripts/install.mjs doctor"
)


class BridgeError(Exception):
    """Why a request could not reach Zen."""


class Connection:
    """One running Zen, through the socket of its native host."""

    def __init__(self, reader, writer, info):
        self.reader = reader
        self.writer = writer
        self.info = info
        self.waiting = {}
        self.open = True
        self.task = asyncio.ensure_future(self._listen())

    @classmethod
    async def dial(cls, path):
        """Opens the socket and says hello. Returns None if nobody answers."""
        writer = None

        async def greet():
            nonlocal writer
            reader, writer = await asyncio.open_unix_connection(str(path), limit=LINE)
            writer.write(b'{"type":"hello"}\n')
            return reader, wire.decode(await reader.readline())

        try:
            reader, info = await asyncio.wait_for(greet(), 3)
        except (OSError, ValueError, asyncio.TimeoutError):
            if writer:
                writer.transport.abort()
            return None
        return cls(reader, writer, info)

    async def _listen(self):
        try:
            while True:
                line = await self.reader.readline()
                if not line.endswith(b"\n"):
                    break
                msg = wire.decode(line)
                answer = self.waiting.get(msg.get("id"))
                if answer and not answer.done():
                    answer.set_result(msg)
        except (OSError, ValueError):
            pass
        finally:
            self.close()

    async def request(self, session, label, method, params, seconds=180):
        if not self.open:
            return self._lost()
        key = str(uuid.uuid4())
        answer = self.waiting[key] = asyncio.get_running_loop().create_future()
        request = {"type": "request", "id": key, "session": session, "label": label, "method": method, "params": params}
        self.writer.write(wire.encode(request) + b"\n")
        try:
            return await asyncio.wait_for(answer, seconds)
        except asyncio.TimeoutError:
            return {"error": f"Zen did not answer within {seconds}s"}
        finally:
            self.waiting.pop(key, None)

    @staticmethod
    def _lost():
        return {"error": "The connection to Zen was lost. The browser may have been closed."}

    def close(self):
        self.open = False
        for answer in self.waiting.values():
            if not answer.done():
                answer.set_result(self._lost())
        self.writer.transport.abort()


class Bridge:
    """This session's way to the browser it uses. Create it inside the event loop."""

    def __init__(self):
        self.session = str(uuid.uuid4())
        self.label = "Claude"
        self.chosen = None  # deviceId
        self.current = None
        self.connecting = asyncio.Lock()

    async def _scan(self):
        """Opens a connection to each running browser. The caller closes the spare ones."""
        found = await asyncio.gather(*(Connection.dial(path) for path in sorted(RUN.glob("*.sock"))))
        return [conn for conn in found if conn]

    @staticmethod
    def _keep(pick, everyone):
        for conn in everyone:
            if conn is not pick:
                conn.close()

    async def connection(self):
        async with self.connecting:
            if self.current and self.current.open:
                return self.current
            everyone = await self._scan()
            pick = None
            if self.chosen:
                pick = next((c for c in everyone if c.info["deviceId"] == self.chosen), None)
            elif len(everyone) == 1:
                pick = everyone[0]
            self._keep(pick, everyone)
            if pick:
                self.current = pick
                return pick
        if self.chosen:
            raise BridgeError("The chosen Zen browser is no longer running. Call list_connected_browsers to see what is available.")
        if everyone:
            names = ", ".join(f"{c.info['name']} ({c.info['deviceId']})" for c in everyone)
            raise BridgeError(f"Several Zen browsers are running: {names}. Ask the user which one to use, then call select_browser.")
        raise BridgeError(NOT_CONNECTED)

    async def call(self, method, params):
        conn = await self.connection()
        return await conn.request(self.session, self.label, method, params)

    async def list(self):
        everyone = await self._scan()
        self._keep(None, everyone)
        in_use = self.current.info["deviceId"] if self.current and self.current.open else None
        return [
            {
                "deviceId": c.info["deviceId"], "name": c.info["name"], "osPlatform": c.info.get("os"),
                "isLocal": True, "onThisComputer": True, "extensionVersion": c.info.get("version"),
                "trustedInput": c.info.get("trustedInput"), "inUse": c.info["deviceId"] == in_use,
            }
            for c in everyone
        ]

    def _use(self, conn):
        if self.current and self.current is not conn:
            self.current.close()
        self.current = conn
        self.chosen = conn.info["deviceId"]

    async def select(self, device_id):
        if self.current and self.current.open and self.current.info["deviceId"] == device_id:
            self.chosen = device_id
            return self.current.info
        everyone = await self._scan()
        pick = next((c for c in everyone if c.info["deviceId"] == device_id), None)
        self._keep(pick, everyone)
        if not pick:
            raise BridgeError(f"No running Zen browser has deviceId {device_id}. Call list_connected_browsers.")
        self._use(pick)
        return pick.info

    async def pair(self):
        """Asks every browser; the first one where the user accepts wins."""
        everyone = await self._scan()
        if not everyone:
            raise BridgeError("No Zen browser is connected.")

        async def invite(conn):
            reply = await conn.request(str(uuid.uuid4()), self.label, "pair", {}, 122)
            return conn, reply.get("result") or {}

        winner = None
        for done in asyncio.as_completed([invite(conn) for conn in everyone]):
            conn, result = await done
            if result.get("accepted"):
                conn.info["name"] = result.get("name")
                winner = conn
                break
        self._keep(winner, everyone)
        if not winner:
            raise BridgeError("The user did not accept the connection in any Zen browser.")
        self._use(winner)
        return winner.info

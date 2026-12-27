"""Tests of the Python side on its own, without a browser. Usage: python3 -m unittest discover test"""
import asyncio
import contextlib
import json
import os
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "server"))

import files  # noqa: E402
import wire  # noqa: E402
from main import to_number  # noqa: E402
from tools import TOOLS  # noqa: E402

DEVICE = "abcd1234-0000"


def talk(*messages, cwd=None, env=None):
    """Sends the messages to a new server and returns everything it says."""
    lines = "".join((m if isinstance(m, str) else json.dumps(m)) + "\n" for m in messages)
    done = subprocess.run(
        [sys.executable, str(ROOT / "server/main.py")], input=lines.encode(), stdout=subprocess.PIPE,
        cwd=cwd, env={**os.environ, **(env or {})}, timeout=20, check=True,
    )
    return [json.loads(line) for line in done.stdout.splitlines()]


def call(name, key=1, **arguments):
    return {"jsonrpc": "2.0", "id": key, "method": "tools/call", "params": {"name": name, "arguments": arguments}}


@contextlib.contextmanager
def slow_zen():
    """A host that takes a moment to answer. Gives the environment that leads to it."""
    with tempfile.TemporaryDirectory(dir="/tmp") as home, socket.socket(socket.AF_UNIX) as server:
        (Path(home) / "run").mkdir()
        server.bind(f"{home}/run/slow.sock")
        server.listen()

        def serve():
            client, _ = server.accept()
            with client, client.makefile("rwb") as pipe:
                pipe.readline()
                pipe.write(b'{"type":"hello","deviceId":"d","name":"Zen"}\n')
                pipe.flush()
                request = wire.decode(pipe.readline())
                time.sleep(0.05)
                pipe.write(wire.encode({"id": request["id"], "result": []}) + b"\n")

        thread = threading.Thread(target=serve)
        thread.start()
        yield {"ZEN_MCP_HOME": home}
        thread.join(5)


class Wire(unittest.TestCase):
    def test_half_an_emoji_survives(self):
        half = json.loads('"a\\ud83d ção 😀"')
        sent = wire.encode({"t": half})
        self.assertEqual(sent, '{"t":"a\\ud83d ção 😀"}'.encode())
        self.assertEqual(wire.decode(sent)["t"], half)

    def test_only_strict_json(self):
        for bad in ("NaN", "Infinity", "{", "", "[" * 100_000):
            with self.assertRaises(ValueError):
                wire.decode(bad)
        self.assertEqual(wire.decode("[1e999, 1.5]"), [None, 1.5])


class Protocol(unittest.TestCase):
    def test_greeting(self):
        ask = {"id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}}
        [hello] = talk(ask)
        self.assertEqual(hello["result"]["protocolVersion"], "2025-06-18")
        self.assertEqual(hello["result"]["serverInfo"]["version"], json.loads((ROOT / "package.json").read_text())["version"])
        ask["params"]["protocolVersion"] = "1999-01-01"
        self.assertEqual(talk(ask)[0]["result"]["protocolVersion"], "2025-11-25")

    def test_answers_even_if_the_client_hangs_up(self):
        said = talk({"id": 1, "method": "tools/list"}, {"id": "x", "method": "ping"})
        self.assertEqual([m["id"] for m in said], [1, "x"])
        self.assertEqual(len(said[0]["result"]["tools"]), len(TOOLS))

    def test_errors(self):
        codes = [m["error"]["code"] for m in talk("{oops", "[]", {"id": 3, "method": "nope"})]
        self.assertEqual(codes, [-32700, -32600, -32601])

    def test_a_cancelled_request_gets_no_answer(self):
        ask, cancel = call("find", 7, query="x", tabId=1), {"method": "notifications/cancelled", "params": {"requestId": 7}}
        with slow_zen() as home:
            self.assertEqual([m["id"] for m in talk(ask, env=home)], [7])
        with slow_zen() as home:
            self.assertEqual(talk(ask, cancel, env=home), [])

    def test_bad_calls(self):
        with tempfile.TemporaryDirectory() as empty:
            said = talk(
                call("nope"), call("find", 2, query="x"), call("browser_batch", 3, actions=[]),
                call("browser_batch", 4, actions=[{"name": "browser_batch", "input": {}}, {"name": "find", "input": {}}]),
                call("upload_image", 5, imageId="a", tabId=1), call("find", 6, query="x", tabId=1),
                env={"ZEN_MCP_HOME": empty},
            )
        said = {m["id"]: m["result"] for m in said}
        self.assertTrue(all(r["isError"] for r in said.values()))
        for key, words in {1: "Unknown tool nope", 2: "tabId is required", 3: "at least one call", 4: "1 action was not run",
                           5: "either ref or coordinate", 6: "No Zen browser is connected"}.items():
            self.assertIn(words, said[key]["content"][-1]["text"])

    def test_numbers_sent_as_text(self):
        self.assertEqual([to_number(v) for v in ("12", " 1.5 ", "-3e2", "12.0")], [12, 1.5, -300, 12])
        for other in ("", "1_000", "inf", "nan", "12px", None, True, 7):
            self.assertIs(to_number(other), other)


class Uploads(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        for name in ("work", "work-other", "work/.ssh"):
            (self.root / name).mkdir()
        self.uri = (self.root / "work").as_uri()

    def file(self, name, data="olá"):
        path = self.root / name
        path.write_text(data, encoding="utf-8")
        return str(path)

    def refused(self, path, words):
        with self.assertRaises(files.FileError) as caught:
            files.read_uploads([path], [self.uri])
        self.assertIn(words, str(caught.exception))

    def test_reads_what_is_allowed(self):
        [found] = files.read_uploads([self.file("work/nota ção.TXT")], [self.uri])
        self.assertEqual(found, {"name": "nota ção.TXT", "mimeType": "text/plain", "data": "b2zDoQ=="})

    def test_refuses_the_rest(self):
        self.refused(self.file("work-other/a.txt"), "outside the folders")
        self.refused(self.file("work/.env"), "credential")
        self.refused(self.file("work/.ssh/config"), "credential")
        self.refused(self.file("work/server.PEM"), "credential")
        self.refused(str(self.root / "work"), "not a file")
        self.refused(str(self.root / "work/none.txt"), "not a file")
        self.refused("a.txt", "absolute")
        link = self.root / "work/innocent.txt"
        link.symlink_to(self.file("work-other/secret.txt"))
        self.refused(str(link), "outside the folders")

    def test_never_the_whole_home(self):
        home = files.real(Path.home())
        self.assertNotIn(home, files.allowed_dirs([Path.home().as_uri(), "file:///"]))
        self.assertNotIn("/", files.allowed_dirs(["file:///"]))


class Host(unittest.IsolatedAsyncioTestCase):
    """The host between a browser and a client that the test plays."""

    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory(dir="/tmp")
        self.addCleanup(self.temp.cleanup)
        self.host = await asyncio.create_subprocess_exec(
            sys.executable, str(ROOT / "host/host.py"), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            env={**os.environ, "ZEN_MCP_HOME": self.temp.name},
        )
        self.to_host({"type": "hello", "deviceId": DEVICE, "name": "Zen", "version": "1"})
        self.assertEqual(await self.from_host(), {"type": "ready"})
        self.socket = Path(self.temp.name) / "run/abcd1234.sock"

    async def asyncTearDown(self):
        if self.host.returncode is None:
            self.host.stdin.close()
            await asyncio.wait_for(self.host.wait(), 5)

    def to_host(self, msg):
        body = wire.encode(msg)
        self.host.stdin.write(struct.pack("<I", len(body)) + body)

    async def from_host(self):
        size = struct.unpack("<I", await asyncio.wait_for(self.host.stdout.readexactly(4), 5))[0]
        self.assertLess(size, 1_000_000)
        return wire.decode(await self.host.stdout.readexactly(size))

    async def client(self):
        reader, writer = await asyncio.open_unix_connection(str(self.socket), limit=1 << 26)
        writer.write(b'{"type":"hello"}\n')
        hello = wire.decode(await asyncio.wait_for(reader.readline(), 5))
        self.assertEqual((hello["deviceId"], hello["pid"]), (DEVICE, self.host.pid))
        return reader, writer

    async def test_only_this_user_can_connect(self):
        self.assertEqual(self.socket.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.socket.parent.stat().st_mode & 0o777, 0o700)

    async def test_requests_answers_and_goodbye(self):
        (reader, writer), (other, second) = await self.client(), await self.client()
        writer.write(wire.encode({"type": "request", "id": "a:b", "session": "s1", "method": "find"}) + b"\n")
        asked = await self.from_host()
        self.assertTrue(asked["id"].endswith(":a:b"))
        self.to_host({"type": "response", "id": asked["id"], "result": "ção" * 500_000})
        answer = wire.decode(await asyncio.wait_for(reader.readline(), 5))
        self.assertEqual((answer["id"], len(answer["result"])), ("a:b", 1_500_000))
        second.write(wire.encode({"type": "request", "id": "c", "session": "s1", "method": "find"}) + b"\n")
        await self.from_host()
        writer.close()
        second.close()
        self.assertEqual(await self.from_host(), {"type": "gone", "session": "s1"})

    async def test_large_requests_travel_in_pieces(self):
        _, writer = await self.client()
        data = '"\\ção😀' * 100_000 + json.loads('"\\ud83d"')
        writer.write(wire.encode({"type": "request", "id": "big", "session": "s", "params": data}) + b"\n")
        pieces = [await self.from_host()]
        while not pieces[-1]["last"]:
            pieces.append(await self.from_host())
        self.assertEqual([p["index"] for p in pieces], list(range(len(pieces))))
        self.assertEqual(wire.decode("".join(p["data"] for p in pieces))["params"], data)

    async def test_leaves_nothing_behind(self):
        self.host.stdin.close()
        self.assertEqual(await asyncio.wait_for(self.host.wait(), 5), 0)
        self.assertFalse(self.socket.exists())


if __name__ == "__main__":
    unittest.main()

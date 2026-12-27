/** Packs the extension: zen-mcp.xpi (trusted input) and zen-mcp-lite.xpi (no privileged code). */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const dist = path.join(root, "dist");
fs.mkdirSync(dist, { recursive: true });

function pack(name, change) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zen-mcp-build-"));
  fs.cpSync(path.join(root, "extension"), dir, { recursive: true, filter: f => path.basename(f) !== ".DS_Store" });
  change?.(dir);
  const out = path.join(dist, name);
  fs.rmSync(out, { force: true });
  execFileSync("zip", ["-qrX", out, "."], { cwd: dir });
  fs.rmSync(dir, { recursive: true });
  console.log(`${path.relative(root, out)}  ${Math.round(fs.statSync(out).size / 1024)} KB`);
}

pack("zen-mcp.xpi");
pack("zen-mcp-lite.xpi", dir => {
  const file = path.join(dir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  delete manifest.experiment_apis;
  manifest.name = "Zen MCP Lite";
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2));
  fs.rmSync(path.join(dir, "experiment"), { recursive: true });
});

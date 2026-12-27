/** Local files: what may be uploaded, and where screenshots are saved. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MAX_BYTES = 10 * 1024 * 1024;
export const SHOTS = path.join(os.tmpdir(), "zen-mcp-screenshots");

const TYPES = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  avif: "image/avif", heic: "image/heic", pdf: "application/pdf", txt: "text/plain", md: "text/markdown", csv: "text/csv",
  html: "text/html", json: "application/json", xml: "application/xml", zip: "application/zip", mp4: "video/mp4",
  mov: "video/quicktime", webm: "video/webm", mp3: "audio/mpeg", wav: "audio/wav", doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

const real = p => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};
const inside = (file, dir) => {
  const rel = path.relative(dir, file);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

// Never uploaded, whatever folder is allowed: a page could talk Claude into it.
const SENSITIVE = /(^|\/)(\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.netrc|\.npmrc|\.pypirc|Keychains|\.env(\.[^/]*)?|id_(rsa|dsa|ecdsa|ed25519)|[^/]*\.(pem|key|p12|pfx|keychain-db))(\/|$)/i;

/** Folders of this session: the client's roots, the working folder and ZEN_MCP_UPLOAD_DIRS. */
export function allowedDirs(roots) {
  const home = real(os.homedir());
  const dirs = [
    ...roots.filter(u => u.startsWith("file:")).map(u => fileURLToPath(u)),
    process.cwd(),
    ...(process.env.ZEN_MCP_UPLOAD_DIRS || "").split(path.delimiter).filter(Boolean),
    SHOTS,
  ];
  // Desktop apps start servers in "/" or the home folder, which would allow everything.
  return [...new Set(dirs.map(real).filter(d => d && d !== home && !inside(home, d)))];
}

export function readUploads(paths, roots) {
  if (!Array.isArray(paths) || !paths.length) {
    throw new Error("paths must list at least one file");
  }
  const dirs = allowedDirs(roots);
  let total = 0;
  return paths.map(p => {
    if (!path.isAbsolute(p)) {
      throw new Error(`${p} is not an absolute path`);
    }
    const file = real(p);
    if (!file || !fs.statSync(file).isFile()) {
      throw new Error(`${p} is not a file`);
    }
    if (SENSITIVE.test(file)) {
      throw new Error(`${p} looks like a credential, so it cannot be uploaded`);
    }
    if (!dirs.some(d => inside(file, d))) {
      throw new Error(
        `${p} is outside the folders this session may upload from (${dirs.join(", ") || "none"}). Copy it into one of them, or ask the user to add its folder to ZEN_MCP_UPLOAD_DIRS.`
      );
    }
    total += fs.statSync(file).size;
    if (total > MAX_BYTES) {
      throw new Error("The files exceed 10 MB in total");
    }
    return {
      name: path.basename(p),
      mimeType: TYPES[path.extname(p).slice(1).toLowerCase()] || "application/octet-stream",
      data: fs.readFileSync(file).toString("base64"),
    };
  });
}

export function saveShot(image) {
  fs.mkdirSync(SHOTS, { recursive: true, mode: 0o700 });
  const file = path.join(SHOTS, `${image.id}.${image.mimeType === "image/png" ? "png" : "jpg"}`);
  fs.writeFileSync(file, Buffer.from(image.data, "base64"));
  return file;
}

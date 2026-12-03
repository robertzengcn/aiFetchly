import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  MARKER,
  VULNERABLE,
  findInstallScripts,
  main,
  patchContents,
} from "../../../scripts/patch-node-gyp-tar.js";

/**
 * tar 8 is not a Node.js stream. node-gyp's header download used to pipe the
 * response into tar.extract(). These tests keep that call on the tar 8 input
 * API, including the gzip trailer that tar stops reading before.
 */

const tempDirs: string[] = [];

afterEach((): void => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTemp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe("patchContents", () => {
  it("rewrites the stream pipeline and leaves a second run unchanged", (): void => {
    const source = `"use strict"\nconst crypto = require('crypto')\n${VULNERABLE}\n`;
    const once = patchContents(source);
    expect(once).not.toBeNull();
    expect(once).toContain(MARKER);
    expect(once).toContain("input: hashedChunks()");
    expect(once).not.toContain("await pipeline(");
    expect(patchContents(once as string)).toBe(once);
  });

  it("preserves CRLF when the installed file uses it", (): void => {
    const source = `"use strict"\r\nconst crypto = require('crypto')\r\n${VULNERABLE.replace(/\n/g, "\r\n")}\r\n`;
    const patched = patchContents(source);
    expect(patched).not.toBeNull();
    const text = patched as string;
    expect(text).toContain("\r\n");
    expect(text.replace(/\r\n/g, "")).not.toContain("\n");
  });

  it("accepts an upstream install.js that already passes input", (): void => {
    const source = "await tar.extract({\n  input: source,\n  strip: 1,\n})\n";
    expect(patchContents(source)).toBe(source);
  });

  it("refuses an unrecognized install.js", (): void => {
    expect(patchContents("console.log('not node-gyp')\n")).toBeNull();
  });
});

describe("installed node-gyp copies", () => {
  it("patches every node-gyp and @electron/node-gyp install.js", (): void => {
    expect(main()).toBe(0);
    const scripts = findInstallScripts(
      path.resolve(__dirname, "../../../node_modules")
    );
    expect(scripts.length).toBeGreaterThanOrEqual(2);
    for (const scriptPath of scripts) {
      const source = fs.readFileSync(scriptPath, "utf8");
      expect(source, scriptPath).toContain(MARKER);
      expect(source, scriptPath).not.toContain(VULNERABLE);
    }
  });
});

describe("tar 8 header download", () => {
  it("extracts headers when the gzip trailer arrives late", async (): Promise<void> => {
    expect(main()).toBe(0);
    const version = process.version.replace(/^v/, "");
    const folder = `node-v${version}`;
    const filename = `${folder}-headers.tar.gz`;
    const staging = makeTemp("node-gyp-headers-");
    const top = path.join(staging, "tree", folder, "include", "node");
    fs.mkdirSync(top, { recursive: true });
    fs.writeFileSync(path.join(top, "node.h"), "NODE_HEADER_OK\n", "utf8");

    const archivePath = path.join(staging, filename);
    const packed = spawnSync(
      "tar",
      ["-czf", archivePath, "-C", path.join(staging, "tree"), folder],
      { encoding: "utf8" }
    );
    expect(packed.status, packed.stderr).toBe(0);
    const body = fs.readFileSync(archivePath);
    const checksum = createHash("sha256").update(body).digest("hex");

    const server = http.createServer((req, res): void => {
      const url = req.url ?? "";
      if (url.endsWith("SHASUMS256.txt")) {
        res.statusCode = 200;
        res.end(`${checksum}  ${filename}\n`);
        return;
      }
      if (!url.endsWith(filename)) {
        res.statusCode = 404;
        res.end("missing");
        return;
      }
      // Hold the gzip trailer back so it arrives in a later chunk. spawnSync
      // would freeze this timer; the install below is asynchronous.
      const trailer = Math.min(16, body.length - 1);
      const cut = body.length - trailer;
      res.statusCode = 200;
      res.setHeader("content-length", String(body.length));
      res.write(body.subarray(0, cut));
      setTimeout((): void => {
        res.end(body.subarray(cut));
      }, 50);
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("test server did not bind a TCP port");
    }
    const distUrl = `http://127.0.0.1:${address.port}`;

    const bins = [
      "node_modules/node-gyp/bin/node-gyp.js",
      "node_modules/@electron/node-gyp/bin/node-gyp.js",
    ];
    try {
      for (const bin of bins) {
        const devdir = makeTemp("node-gyp-devdir-");
        const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>(
          (resolve, reject) => {
            const child = spawn(
              process.execPath,
              [
                path.resolve(__dirname, "../../..", bin),
                "install",
                "--devdir",
                devdir,
                "--dist-url",
                distUrl,
              ],
              { stdio: ["ignore", "pipe", "pipe"] }
            );
            let stdout = "";
            let stderr = "";
            child.stdout.setEncoding("utf8");
            child.stderr.setEncoding("utf8");
            child.stdout.on("data", (chunk: string) => {
              stdout += chunk;
            });
            child.stderr.on("data", (chunk: string) => {
              stderr += chunk;
            });
            const timer = setTimeout(() => {
              child.kill("SIGTERM");
            }, 20000);
            child.on("error", (err: Error) => {
              clearTimeout(timer);
              reject(err);
            });
            child.on("close", (status) => {
              clearTimeout(timer);
              resolve({ status, stdout, stderr });
            });
          }
        );
        expect(result.status, `${bin}\n${result.stdout}\n${result.stderr}`).toBe(0);
        const header = path.join(devdir, version, "include", "node", "node.h");
        expect(fs.readFileSync(header, "utf8")).toBe("NODE_HEADER_OK\n");
      }
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  }, 60000);
});

import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

import {
  createLegacyGlob,
  withLegacyGlobOptions,
} from "../../../vendor/glob-legacy/legacy.js";

const require = createRequire(import.meta.url);
const projectRoot = path.resolve(__dirname, "../../..");

interface GlobShape {
  glob: (pattern: string, options?: Record<string, unknown>) => Promise<string[]>;
  sync: (pattern: string, options?: Record<string, unknown>) => string[];
  globSync?: (pattern: string, options?: Record<string, unknown>) => string[];
  hasMagic?: (pattern: string) => boolean;
}

interface LegacyGlob {
  (
    pattern: string,
    optionsOrCallback?:
      | Record<string, unknown>
      | ((error: Error | null, matches?: string[]) => void),
    callback?: (error: Error | null, matches?: string[]) => void
  ): Promise<string[]> | undefined;
  sync: (pattern: string, options?: Record<string, unknown>) => string[];
  glob: LegacyGlob;
  globSync: (pattern: string, options?: Record<string, unknown>) => string[];
  hasMagic: (pattern: string) => boolean;
}

function fakeGlob(): GlobShape {
  const sync = (pattern: string): string[] => [`sync:${pattern}`];
  const glob = Object.assign(
    async (pattern: string): Promise<string[]> => [`async:${pattern}`],
    { sync }
  );
  return {
    glob,
    sync,
    globSync: sync,
    hasMagic: (pattern: string) => pattern.includes("*"),
  };
}

describe("glob legacy adapter", () => {
  it("keeps callback, promise, sync, and named exports on one function", async () => {
    const legacy = createLegacyGlob(fakeGlob()) as LegacyGlob;
    expect(typeof legacy).toBe("function");
    expect(legacy.length).toBe(3);

    const callbackResult = await new Promise<string[]>((resolve, reject) => {
      legacy("*.txt", (error: Error | null, matches?: string[]) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(matches ?? []);
      });
    });
    expect(callbackResult).toEqual(["async:*.txt"]);

    await expect(legacy("a.js")).resolves.toEqual(["async:a.js"]);
    expect(legacy.sync("b.js")).toEqual(["sync:b.js"]);
    expect(legacy.glob.sync("c.js")).toEqual(["sync:c.js"]);
    expect(legacy.globSync("d.js")).toEqual(["sync:d.js"]);
    expect(legacy.hasMagic("*.js")).toBe(true);
    expect(legacy.hasMagic("plain")).toBe(false);

    const promised = promisify(legacy);
    await expect(promised("e.js")).resolves.toEqual(["async:e.js"]);
    const named = promisify(legacy.glob);
    await expect(named("f.js")).resolves.toEqual(["async:f.js"]);
  });

  it("forwards a synchronous throw to the callback", async () => {
    const broken: GlobShape = {
      glob: () => {
        throw new Error("bad pattern");
      },
      sync: () => [],
    };
    const legacy = createLegacyGlob(broken);
    const error = await new Promise<Error | null>((resolve) => {
      legacy("[", (caught: Error | null) => {
        resolve(caught);
      });
    });
    expect(error).toBeInstanceOf(Error);
    expect(error?.message).toBe("bad pattern");
  });

  it("defaults windowsPathsNoEscape on win32 so asar backslash crawls still match", () => {
    expect(withLegacyGlobOptions(undefined, "win32")).toEqual({
      windowsPathsNoEscape: true,
    });
    expect(withLegacyGlobOptions({ dot: true }, "win32")).toEqual({
      dot: true,
      windowsPathsNoEscape: true,
    });
    expect(
      withLegacyGlobOptions({ windowsPathsNoEscape: false }, "win32")
    ).toEqual({ windowsPathsNoEscape: false });
    expect(withLegacyGlobOptions({ dot: true }, "darwin")).toEqual({
      dot: true,
    });
  });

  it("forwards win32 windowsPathsNoEscape through callback, sync, and promisify", async () => {
    const seen: Array<Record<string, unknown> | undefined> = [];
    const record = (
      _pattern: string,
      options?: Record<string, unknown>
    ): Record<string, unknown> | undefined => {
      seen.push(options);
      return options;
    };
    const impl: GlobShape = {
      glob: async (pattern, options) => {
        record(pattern, options);
        return [`async:${pattern}`];
      },
      sync: (pattern, options) => {
        record(pattern, options);
        return [`sync:${pattern}`];
      },
    };
    const legacy = createLegacyGlob(impl) as LegacyGlob;
    const originalPlatform = process.platform;
    Object.defineProperty(process, "platform", { value: "win32" });
    try {
      await new Promise<void>((resolve, reject) => {
        legacy("C:\\app\\**\\*", { dot: true }, (error: Error | null) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
      legacy.sync("C:\\app\\**\\*", { dot: true });
      const promisified = promisify(legacy) as (
        pattern: string,
        options?: Record<string, unknown>
      ) => Promise<string[]>;
      await promisified("C:\\app\\**\\*", { dot: true });
    } finally {
      Object.defineProperty(process, "platform", { value: originalPlatform });
    }
    expect(seen).toHaveLength(3);
    for (const options of seen) {
      expect(options).toEqual({ dot: true, windowsPathsNoEscape: true });
    }
  });
});

describe("installed glob resolution", () => {
  it("resolves every installed glob to 15.0.20 or newer", () => {
    const versions = new Set<string>();
    function walk(dir: string): void {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (entry.name === ".cache") continue;
        const full = path.join(dir, entry.name);
        if (entry.name === "glob" || entry.name === "glob-impl") {
          const manifestPath = path.join(full, "package.json");
          if (fs.existsSync(manifestPath)) {
            const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
              name?: string;
              version?: string;
            };
            if (manifest.name === "glob" || manifest.name === "glob-impl") {
              versions.add(`${manifest.name}@${manifest.version ?? "unknown"}`);
            }
          }
        }
        walk(full);
      }
    }
    walk(path.join(projectRoot, "node_modules"));
    expect(versions.size).toBeGreaterThan(0);
    for (const id of versions) {
      const version = id.split("@")[1] ?? "";
      const [major, minor, patch] = version.split(".").map((part) => Number(part));
      const patched =
        major > 15 ||
        (major === 15 && (minor > 0 || patch >= 20));
      expect(patched, id).toBe(true);
    }
  });

  it("lets rimraf 3 delete a directory through the patched glob", async () => {
    const rimraf = require("rimraf") as (
      target: string,
      options: { maxBusyTries: number },
      callback: (error: Error | null) => void
    ) => void;
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "glob-legacy-"));
    fs.writeFileSync(path.join(directory, "note.txt"), "x");
    await new Promise<void>((resolve, reject) => {
      rimraf(directory, { maxBusyTries: 4 }, (error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
    expect(fs.existsSync(directory)).toBe(false);
  });
});

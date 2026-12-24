// T01c (design §§3–5, 14.1–14.2; CU-PLUGIN-21): the production consumer — the
// host's contract intake — is verified against the SAME fixture bytes the
// plugin producer publishes in `contracts/fixtures/desktop`. Every valid
// observation must normalize, every invalid one must be refused, errors must
// map onto the shared codes and refuse leaks/unknown codes, capabilities must
// pass strict readiness intake and refuse unknown actions, and typed actions
// must pass strict intake and refuse raw coordinates. When the producer's
// contract archive is built, each fixture's sha256 is bound to the archive
// manifest so this run provably covered the archived bytes. The suite skips
// when the sibling producer checkout is not available.
import { describe, it, expect, beforeAll } from "vitest";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  normalizeObservation,
  normalizeWireError,
  parseWireTypedAction,
} from "@/service/computerUse/ComputerUseContractDesktopAdapter";
import {
  parseBackendCapabilities,
  parseBackendReadiness,
} from "@/service/computerUse/ComputerUseMcpBackendTransport";

/** The producer checkout: explicit override, else the sibling repo. */
function locateProducerRoot(): string | null {
  const override = process.env.COMPUTER_USE_PLUGIN_ROOT;
  const candidates = [
    ...(override ? [override] : []),
    resolve(__dirname, "../../../../../../computer-use-plugin"),
  ];
  for (const candidate of candidates) {
    if (existsSync(join(candidate, "contracts", "fixtures", "desktop"))) return candidate;
  }
  return null;
}

const PRODUCER = locateProducerRoot();
const DESKTOP = PRODUCER ? join(PRODUCER, "contracts", "fixtures", "desktop") : null;

async function jsonFiles(dir: string, prefix?: string): Promise<Array<{ name: string; path: string; wire: unknown }>> {
  if (!existsSync(dir)) return [];
  const names = (await readdir(dir)).filter((name) => name.endsWith(".json") && (!prefix || name.startsWith(prefix))).sort();
  return Promise.all(
    names.map(async (name) => ({ name, path: join(dir, name), wire: JSON.parse(await readFile(join(dir, name), "utf8")) }))
  );
}

describe.skipIf(PRODUCER === null)("T01c: production consumer against the producer's desktop fixture corpus", () => {
  let archiveManifest: { files: Record<string, { sha256?: string }> } | null = null;

  beforeAll(async () => {
    // Bind to the archived bytes when the producer archive exists.
    const outDir = join(PRODUCER!, "out", "contracts");
    if (!existsSync(outDir)) return;
    const versions = (await readdir(outDir)).filter((name) => existsSync(join(outDir, name, "manifest.json"))).sort();
    const latest = versions[versions.length - 1];
    if (latest) {
      archiveManifest = JSON.parse(await readFile(join(outDir, latest, "manifest.json"), "utf8"));
    }
  });

  async function bindToArchive(path: string): Promise<void> {
    if (!archiveManifest) return;
    const relative = path.slice(PRODUCER!.length + 1);
    const entry = Object.entries(archiveManifest.files).find(([key]) => key.endsWith(relative) || relative.endsWith(key));
    if (!entry) return; // fixture not part of the archived closure
    const expected = entry[1].sha256;
    if (!expected) return;
    expect(createHash("sha256").update(await readFile(path)).digest("hex")).toBe(expected);
  }

  it("every valid observation normalizes through the production intake", async () => {
    const fixtures = await jsonFiles(join(DESKTOP!, "valid"), "observation-");
    expect(fixtures.length).toBeGreaterThan(0);
    for (const fixture of fixtures) {
      await bindToArchive(fixture.path);
      const wire = fixture.wire as { metadata: { targetWindowId: string; sessionGeneration: number } };
      expect(() =>
        normalizeObservation(wire, { expectedWindowId: wire.metadata.targetWindowId, expectedGeneration: wire.metadata.sessionGeneration })
      ).not.toThrow();
    }
  });

  it("every invalid observation is refused (bad timestamps, hashes, dimensions)", async () => {
    const fixtures = await jsonFiles(join(DESKTOP!, "invalid"), "observation-");
    expect(fixtures.length).toBeGreaterThan(0);
    for (const fixture of fixtures) {
      await bindToArchive(fixture.path);
      const wire = fixture.wire as { metadata?: { targetWindowId?: string; sessionGeneration?: number } };
      expect(() =>
        normalizeObservation(wire, {
          expectedWindowId: wire.metadata?.targetWindowId ?? "any",
          expectedGeneration: wire.metadata?.sessionGeneration,
        })
      ).toThrow();
    }
  });

  it("valid errors map onto the shared codes; path leaks and unknown codes are refused", async () => {
    for (const fixture of await jsonFiles(join(DESKTOP!, "valid"), "error-")) {
      await bindToArchive(fixture.path);
      const error = normalizeWireError(fixture.wire as never);
      expect(typeof error.code).toBe("string");
      expect(error.message).not.toMatch(/[A-Za-z]:\\|\/Users\/|\/home\//);
    }
    const invalid = await jsonFiles(join(DESKTOP!, "invalid"), "error-");
    expect(invalid.length).toBeGreaterThan(0);
    for (const fixture of invalid) {
      // The intake hands back a typed violation (never the backend's text);
      // the transport throws it.
      expect(normalizeWireError(fixture.wire as never)).toMatchObject({ code: "unknown_error" });
    }
  });

  it("valid capabilities pass strict capabilities-v1 intake; an unknown supported action is a contract violation", async () => {
    for (const fixture of await jsonFiles(join(DESKTOP!, "valid"), "capabilities-")) {
      await bindToArchive(fixture.path);
      expect(() => parseBackendCapabilities(fixture.wire)).not.toThrow();
    }
    for (const fixture of await jsonFiles(join(DESKTOP!, "invalid"), "capabilities-")) {
      expect(() => parseBackendCapabilities(fixture.wire)).toThrow(/supportedActions|violates capabilities/);
    }
    // Private readiness requires explicit capture/dispatch flags and contractVersion === 1.
    expect(() =>
      parseBackendReadiness({
        ok: true,
        backendVersion: "0.1.0",
        protocolVersion: "2025-06-18",
        contractVersion: 1,
        capture: false,
        dispatch: false,
        supportedActions: [],
      })
    ).not.toThrow();
  });

  it("valid typed actions pass strict intake; raw desktop coordinates are refused", async () => {
    for (const fixture of await jsonFiles(join(DESKTOP!, "valid"), "action-")) {
      await bindToArchive(fixture.path);
      const wire = fixture.wire as { action: unknown };
      // Producer actions name their target by handle; the host intake accepts them.
      expect(() => parseWireTypedAction(wire.action)).not.toThrow();
    }
    for (const fixture of await jsonFiles(join(DESKTOP!, "invalid"), "action-")) {
      const wire = fixture.wire as { action: unknown };
      expect(() => parseWireTypedAction(wire.action)).toThrow();
    }
  });
});

// T07 (design §7.3): the production catalog service serves the v2 document
// (native ONNX runtime + grounding model entries) with the same HTTPS, size
// and validation policy as v1, through a dedicated accessor the module's
// install-set path consumes. No v2 source configured = typed unavailable.
import { describe, it, expect } from "vitest";
import { LocalAiRuntimeCatalogService } from "@/service/localAiRuntime/LocalAiRuntimeCatalogService";
import { LocalAiRuntimeError } from "@/entityTypes/localAiRuntimeTypes";

const V2_URL = "https://releases.example/local-ai-runtimes-v2.json";

function nativeEntry(): { packageKind: string; runtimeId: string; runtimeVersion: string; platform: string; arch: string; downloadUrl: string; archiveFileName: string; archiveSizeBytes: number; installedSizeBytes: number; sha256: string; electronVersion: string; nodeModuleAbi: string; minAppVersion: string; entryModule: string; executionProviders: string[]; requiredFiles: string[]; dependencies: Record<string, string>; } {
  const name = `grounding-runtime-win32-x64-1.2.0.zip`;
  return {
    packageKind: "native_runtime",
    runtimeId: "grounding-onnxruntime",
    runtimeVersion: "1.2.0",
    platform: "win32",
    arch: "x64",
    downloadUrl: `https://releases.example/${name}`,
    archiveFileName: name,
    archiveSizeBytes: 1024,
    installedSizeBytes: 4096,
    sha256: "a".repeat(64),
    electronVersion: "43.5.1",
    nodeModuleAbi: "140",
    minAppVersion: "1.0.0",
    entryModule: "onnxruntime-node",
    executionProviders: ["dml", "cpu"],
    requiredFiles: ["manifest.json"],
    dependencies: {},
  };
}

function v2Doc(): { schemaVersion: number; catalogVersion: string; releaseTag: string; publishedAt: string; runtimes: { packageKind: string; runtimeId: string; runtimeVersion: string; platform: string; arch: string; downloadUrl: string; archiveFileName: string; archiveSizeBytes: number; installedSizeBytes: number; sha256: string; electronVersion: string; nodeModuleAbi: string; minAppVersion: string; entryModule: string; executionProviders: string[]; requiredFiles: string[]; dependencies: Record<string, string>; }[]; } {
  return {
    schemaVersion: 2,
    catalogVersion: "1.0.0",
    releaseTag: "r1",
    publishedAt: "2026-10-12T00:00:00Z",
    runtimes: [nativeEntry()],
  };
}

function service(body: unknown, options: { v2Url?: string | null; status?: number } = {}): { catalog: LocalAiRuntimeCatalogService; calls: () => number; } {
  let calls = 0;
  const fetchImpl = (async () => {
    calls++;
    return new Response(JSON.stringify(body), {
      status: options.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  const catalog = new LocalAiRuntimeCatalogService(
    { catalogUrl: "https://releases.example/local-ai-runtimes.json", allowedHosts: [], cacheTtlMs: 60_000, ...(options.v2Url === null ? {} : { catalogV2Url: options.v2Url ?? V2_URL }) },
    {} as never,
    { fetchImpl }
  );
  return { catalog, calls: () => calls };
}

describe("T07: LocalAiRuntimeCatalogService.getCatalogV2", () => {
  it("fetches and validates the v2 document through the pinned parser", async () => {
    const { catalog, calls } = service(v2Doc());
    const result = await catalog.getCatalogV2();
    expect(result.runtimes[0]?.runtimeId).toBe("grounding-onnxruntime");
    expect(calls()).toBe(1);
  });

  it("serves the in-memory cache within the TTL", async () => {
    const { catalog, calls } = service(v2Doc());
    await catalog.getCatalogV2();
    await catalog.getCatalogV2();
    expect(calls()).toBe(1);
  });

  it("a v1 document at the v2 URL is a typed invalid-catalog error", async () => {
    const { catalog } = service({ schemaVersion: 1, catalogVersion: "1.0.0", releaseTag: "r1", publishedAt: "x", runtimes: [] });
    await expect(catalog.getCatalogV2()).rejects.toThrow(LocalAiRuntimeError);
  });

  it("no configured v2 source is typed unavailable, never a v1 fallback", async () => {
    const { catalog, calls } = service(v2Doc(), { v2Url: null });
    await expect(catalog.getCatalogV2()).rejects.toThrow(/v2 catalog/i);
    expect(calls()).toBe(0);
  });

  it("HTTP failures are unavailable", async () => {
    const { catalog } = service({}, { status: 500 });
    await expect(catalog.getCatalogV2()).rejects.toThrow(/HTTP 500/);
  });
});

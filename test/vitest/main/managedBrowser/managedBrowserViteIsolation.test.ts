import * as path from "node:path";
import { describe, expect, it } from "vitest";

interface ViteWorkerConfigLike {
  readonly build?: {
    readonly outDir?: string;
    readonly emptyOutDir?: boolean;
    readonly rollupOptions?: {
      readonly output?: {
        readonly dir?: string;
        readonly entryFileNames?: string;
      };
    };
  };
}

type ViteConfigFactory = (env: {
  mode: string;
  command: string;
}) => ViteWorkerConfigLike;

describe("ManagedBrowser Vite output isolation", () => {
  it("outputs ManagedBrowser and cache workers to .vite/build instead of dist/childprocess", async () => {
    const root = process.cwd();
    const cases: ReadonlyArray<{
      readonly configFile: string;
      readonly expectedEntry: string;
    }> = [
      {
        configFile: "vite.managedBrowserWorker.config.mjs",
        expectedEntry: "ManagedBrowser.js",
      },
      {
        configFile: "vite.managedBrowserCacheWorker.config.mjs",
        expectedEntry: "ManagedBrowserCacheWorker.js",
      },
    ];

    for (const item of cases) {
      const mod = (await import(path.join(root, item.configFile))) as {
        default: ViteConfigFactory;
      };
      const resolved = mod.default({ mode: "production", command: "build" });
      expect(resolved.build?.outDir).toBe(".vite/build");
      expect(resolved.build?.emptyOutDir).toBe(false);
      expect(resolved.build?.rollupOptions?.output?.dir).toBeUndefined();
      expect(resolved.build?.rollupOptions?.output?.entryFileNames).toBe(
        item.expectedEntry
      );
    }
  });

  it("keeps vite.e2e.managedBrowserWorker.config.mjs targeting .vite/e2e/build", async () => {
    const mod = (await import(
      path.join(process.cwd(), "vite.e2e.managedBrowserWorker.config.mjs")
    )) as { default: ViteWorkerConfigLike };
    expect(mod.default.build?.outDir).toBe(".vite/e2e/build");
    expect(mod.default.build?.emptyOutDir).toBe(false);
    expect(mod.default.build?.rollupOptions?.output?.dir).toBe(
      ".vite/e2e/build"
    );
    expect(mod.default.build?.rollupOptions?.output?.entryFileNames).toBe(
      "ManagedBrowser.js"
    );
  });

  it("prevents vite.render.config.mjs from emptying dist/childprocess on standalone yarn build", async () => {
    const mod = (await import(
      path.join(process.cwd(), "vite.render.config.mjs")
    )) as { default: ViteWorkerConfigLike };
    expect(mod.default.build?.emptyOutDir).toBe(false);
  });
});

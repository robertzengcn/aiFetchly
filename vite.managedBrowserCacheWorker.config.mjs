import { defineConfig, loadEnv } from "vite";
import alias from "@rollup/plugin-alias";
import * as path from "path";
import ClosePlugin from "./vite-plugin-close.js";
import { ZOD_SSR_NO_EXTERNAL } from "./vite.workerSsrNoExternal.mjs";
import { nodeResolve } from "@rollup/plugin-node-resolve";
import sourcemaps from "rollup-plugin-sourcemaps";

export default ({ mode }) => {
  process.env = { ...process.env, ...loadEnv(mode, process.cwd()) };
  return defineConfig({
    plugins: [alias(), nodeResolve(), sourcemaps(), ClosePlugin()],
    resolve: {
      alias: { "@": path.resolve(__dirname, "./src") },
      conditions: ["node"],
    },
    // SSR builds externalize node_modules by default, but the packaged
    // worker lives under app.asar.unpacked where modules that only live
    // inside app.asar cannot be resolved; bundle zod (pure JS) instead.
    ssr: {
      noExternal: ZOD_SSR_NO_EXTERNAL,
    },
    build: {
      outDir: ".vite/build",
      emptyOutDir: false,
      rollupOptions: {
        input: {
          ManagedBrowserCacheWorker: path.resolve(
            __dirname,
            "src/childprocess/managed-browser-cache/index.ts"
          ),
        },
        output: {
          entryFileNames: "ManagedBrowserCacheWorker.js",
          format: "cjs",
        },
        // The cache worker touches NO database and NO browser — only the
        // filesystem and the parent port. Keep externals minimal.
        external: ["sqlite3", "bindings", "electron"],
      },
      sourcemap: true,
      ssr: true,
    },
  });
};

/**
 * Production grounding worker host (design §5.6; T01/T06).
 *
 * Composition-root helper: forks the packaged `GroundingWorker.js` (built by
 * vite.groundingWorker.config.mjs) as an Electron utility process and adapts
 * it to the structural `GroundingWorkerProcess` the client consumes. Lives
 * beside the other main-process composition (it imports Electron directly,
 * unlike the Electron-free services) and is never loaded by unit tests; the
 * probe logic it feeds is `probeGroundingModel` in the service layer.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { app, utilityProcess } from "electron";
import { spawnOwned } from "@/main-process/lifecycle/ownedSpawn";
import type {
  GroundingWorkerFactory,
  GroundingWorkerProcess,
} from "@/service/computerUse/ComputerUseGroundingClient";
import {
  buildPackagedWorkerEnv,
  resolvePackagedWorkerPath,
} from "@/utils/packagedWorkerPath";

/** Candidates mirror the embedding worker: dev `.vite/build` and packaged layouts. */
export function resolveGroundingWorkerPath(runtime: {
  dirname: string;
  cwd: string;
  resourcesPath: string | undefined;
  existsSync: (p: string) => boolean;
}): string | null {
  const options = {
    dirnameRelativePaths: [
      "GroundingWorker.js",
      path.join("childprocess", "GroundingWorker.js"),
      path.join("..", "childprocess", "GroundingWorker.js"),
    ],
    cwdRelativePaths: [
      path.join("dist", "childprocess", "GroundingWorker.js"),
      path.join(".vite", "build", "GroundingWorker.js"),
      path.join(".vite", "build", "childprocess", "GroundingWorker.js"),
    ],
  };
  return resolvePackagedWorkerPath(runtime, options);
}

/**
 * Fork the worker on demand. The process handle forwards `message`/`exit`
 * to listeners registered by the client; a missing build output throws so
 * the caller fails closed instead of waiting on a reply timeout.
 */
export function createGroundingWorkerProcessFactory(): GroundingWorkerFactory {
  return () => {
    const electronProcess = process as NodeJS.Process & { resourcesPath?: string };
    const childPath = resolveGroundingWorkerPath({
      dirname: __dirname,
      cwd: process.cwd(),
      resourcesPath: electronProcess.resourcesPath,
      existsSync,
    });
    if (!childPath) {
      throw new Error("GroundingWorker.js build output not found");
    }
    // AC-05: the fork goes through the owned-spawn gate and lands in the
    // owned-process registry, so the shutdown force phase can see it.
    const child = spawnOwned("grounding-worker", () =>
      utilityProcess.fork(childPath, [], {
        stdio: "pipe",
        env: buildPackagedWorkerEnv({
          extraEnv: {
            ELECTRON_APP_NAME: app.getName(),
            ELECTRON_USER_DATA_PATH: app.getPath("userData"),
          },
        }),
      })
    );
    const messageListeners = new Set<(message: unknown) => void>();
    const exitListeners = new Set<(code: number) => void>();
    // The project's Electron shim narrows UtilityProcess to the JSON-string
    // usage of other modules. The grounding protocol relies on the real API:
    // structured-clone objects (image bytes are never JSON-encoded — audit
    // A09) and `message` events delivered as `{ data }` MessageEvents.
    const processPort = child as unknown as {
      postMessage(message: unknown, transfer?: unknown[]): void;
      on(event: "message", listener: (payload: unknown) => void): unknown;
      once(event: "exit", listener: (code: number) => void): unknown;
      kill(): boolean | void;
    };
    processPort.on("message", (payload) => {
      const data =
        typeof payload === "object" && payload !== null && "data" in payload
          ? (payload as { data: unknown }).data
          : payload;
      for (const listener of [...messageListeners]) listener(data);
    });
    processPort.once("exit", (code) => {
      for (const listener of [...exitListeners]) listener(code);
    });
    const handle: GroundingWorkerProcess = {
      postMessage: (message) => processPort.postMessage(message),
      on: (_event, listener) => {
        messageListeners.add(listener);
      },
      once: (_event, listener) => {
        exitListeners.add(listener);
      },
      kill: () => processPort.kill(),
    };
    return handle;
  };
}

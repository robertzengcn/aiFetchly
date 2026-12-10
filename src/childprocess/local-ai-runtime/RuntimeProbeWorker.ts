import { installWorkerShutdownResponder } from "@/childprocess/lib/workerShutdownResponder";
"use strict";
/**
 * Local AI Runtime — disposable probe worker entry.
 *
 * Runs in an Electron `utilityProcess` spawned by `DisposableVoiceRuntimeProbe`
 * during runtime install/repair. Receives one `probe` message, loads the staged
 * runtime's native addon via a scoped `createRequire`, verifies each required
 * export is a function, posts a `result`, and EXITS immediately so the OS
 * releases the native-module file lock (required on Windows for the parent's
 * staging -> version rename).
 *
 * The dispatch core is exported as `dispatchProbeMessage` (DI'd sink) so it is
 * unit-testable without forking. Hard rules (CLAUDE.md): no DB / TypeORM /
 * Model / Module imports; validate every inbound message.
 */
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  runtimeProbeRequestSchema,
  type RuntimeProbeResult,
} from "@/schemas/worker/runtimeProbe";
import { patchSherpaNativeOnnxInDirSync } from "@/service/localAiRuntime/LocalAiRuntimeMachOPatcher";

interface ParentPortMessageEvent {
  data: string;
}

interface WorkerParentPort {
  on: (
    event: "message",
    handler: (event: ParentPortMessageEvent) => void | Promise<void>
  ) => void;
  postMessage: (message: string) => void;
}

/** Result row reported for each requested export. */
export interface RuntimeProbeExportOutcome {
  name: string;
  present: boolean;
}

/** Audit R06: per-provider initialization outcome on the health graph. */
export interface RuntimeProbeProviderOutcome {
  name: string;
  initialized: boolean;
}

/** Sink the dispatcher uses to post results + exit. Abstracted for testing. */
export interface ProbeSink {
  post(message: RuntimeProbeResult): void;
  exit(code: number): void;
}

function buildResult(
  requestId: string,
  ok: boolean,
  exports: readonly RuntimeProbeExportOutcome[],
  errorMessage?: string,
  providers?: readonly RuntimeProbeProviderOutcome[]
): RuntimeProbeResult {
  return {
    type: "result",
    requestId,
    ok,
    exports: exports.map((e) => ({ name: e.name, present: e.present })),
    ...(errorMessage !== undefined ? { errorMessage } : {}),
    ...(providers !== undefined ? { providers: providers.map((p) => ({ name: p.name, initialized: p.initialized })) } : {}),
  };
}

/** The narrow onnxruntime-node surface the health check needs. */
interface InferenceSessionFactory {
  create(
    model: string | Uint8Array,
    options?: Record<string, unknown>
  ): Promise<{ release?(): Promise<void> }>;
}

/**
 * Audit R06: initialize every declared execution provider (CPU always) on the
 * packaged health graph. An export symbol alone proves nothing about whether
 * the native engine can actually run a model with that provider.
 */
export async function checkProvidersOnHealthGraph(input: {
  readonly runtimeRoot: string;
  readonly healthGraphPath: string;
  readonly executionProviders: readonly string[];
  readonly createSession: InferenceSessionFactory["create"] | undefined;
}): Promise<{ readonly ok: boolean; readonly outcomes: RuntimeProbeProviderOutcome[]; readonly errorMessage?: string }> {
  const graphPath = path.join(input.runtimeRoot, input.healthGraphPath);
  if (!existsSync(graphPath)) {
    return {
      ok: false,
      outcomes: [],
      errorMessage: `Health graph not found in the runtime package: ${input.healthGraphPath}`,
    };
  }
  if (!input.createSession) {
    return {
      ok: false,
      outcomes: [],
      errorMessage: "Runtime exposes no InferenceSession.create to initialize providers with",
    };
  }
  const providers = [...new Set([...input.executionProviders, "cpu"])];
  const outcomes: RuntimeProbeProviderOutcome[] = [];
  let firstFailure: string | undefined;
  for (const provider of providers) {
    try {
      const session = await input.createSession(graphPath, { executionProviders: [provider] });
      await session?.release?.();
      outcomes.push({ name: provider, initialized: true });
    } catch (error) {
      outcomes.push({ name: provider, initialized: false });
      if (firstFailure === undefined) {
        firstFailure = `${provider}: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
  }
  const ok = outcomes.every((outcome) => outcome.initialized);
  return {
    ok,
    outcomes,
    ...(ok ? {} : { errorMessage: `Execution provider check failed on the health graph (${firstFailure})` }),
  };
}

/**
 * Load `entryModule` from the staged runtime root, verify every name in
 * `requiredExports` is a function, and — when a health graph is declared —
 * initialize every declared execution provider on it. Sink-injected for tests.
 */
export async function dispatchProbeMessage(
  raw: unknown,
  sink: ProbeSink
): Promise<void> {
  const parsed = runtimeProbeRequestSchema.safeParse(raw);
  if (!parsed.success) {
    sink.post(
      buildResult(
        "unknown",
        false,
        [],
        `Invalid probe request: ${parsed.error.message}`
      )
    );
    return;
  }
  const { requestId, runtimeRoot, entryModule, requiredExports, executionProviders, healthGraphPath } =
    parsed.data;

  try {
    if (!process.env.PWD) {
      process.env.PWD = runtimeRoot;
    }
    if (process.platform === "darwin" && entryModule === "sherpa-onnx-node") {
      patchSherpaNativeOnnxInDirSync(runtimeRoot);
    }
    const runtimeRequire = createRequire(
      path.join(runtimeRoot, "package.json")
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const mod = (runtimeRequire(entryModule) as Record<string, unknown>) ?? {};
    const outcomes: RuntimeProbeExportOutcome[] = requiredExports.map(
      (name) => ({
        name,
        present: typeof mod[name] === "function",
      })
    );
    let ok = outcomes.every((o) => o.present);
    const missing = outcomes
      .filter((o) => !o.present)
      .map((o) => o.name)
      .join(", ");
    let errorMessage = ok ? undefined : `Missing required exports: ${missing}`;
    let providers: RuntimeProbeProviderOutcome[] | undefined;
    if (ok && healthGraphPath !== undefined) {
      const inferenceSession = mod.InferenceSession as
        | { create?: InferenceSessionFactory["create"] }
        | undefined;
      const health = await checkProvidersOnHealthGraph({
        runtimeRoot,
        healthGraphPath,
        executionProviders: executionProviders ?? [],
        createSession: inferenceSession?.create?.bind(inferenceSession),
      });
      providers = [...health.outcomes];
      if (!health.ok) {
        ok = false;
        errorMessage = health.errorMessage;
      }
    }
    sink.post(buildResult(requestId, ok, outcomes, errorMessage, providers));
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : String(error);
    sink.post(
      buildResult(
        requestId,
        false,
        [],
        `Native load failed: ${errorMessage}`
      )
    );
  }
}

// --- Process wiring (only active when forked as a utilityProcess) -----------

const parentPort = (
  process as unknown as { parentPort?: WorkerParentPort }
).parentPort;
// §7 graceful shutdown (design §7): ack + prompt clean exit; the
// parent observes exit and force-verifies (ack is not exit proof).
const shutdownResponder = installWorkerShutdownResponder({
  send: (message) => parentPort?.postMessage(JSON.stringify(message)),
});


if (parentPort) {
  const sink: ProbeSink = {
    post: (message) => {
      try {
        parentPort.postMessage(JSON.stringify(message));
      } catch (postError) {
        const msg =
          postError instanceof Error ? postError.message : String(postError);
        console.error(`[RuntimeProbeWorker] Failed to post message: ${msg}`);
      }
    },
    exit: (code) => process.exit(code),
  };

  parentPort.on("message", async (event: ParentPortMessageEvent) => {  parentPort.on("message", (event: ParentPortMessageEvent) => {
    let raw: unknown = event.data;
    if (typeof raw === "string") {
      try {
        raw = JSON.parse(raw);
      } catch {
        return;
      }
    }
    shutdownResponder.handle(raw);
  });

    let parsed: unknown;
    try {
      parsed = JSON.parse(event.data);
    } catch (parseError) {
      const msg =
        parseError instanceof Error ? parseError.message : String(parseError);
      console.error(`[RuntimeProbeWorker] Non-JSON inbound: ${msg}`);
      sink.post(
        buildResult("unknown", false, [], "Inbound message is not valid JSON.")
      );
      sink.exit(1);
      return;
    }
    await dispatchProbeMessage(parsed, sink);
    // One-shot probe complete: exit now so the parent can observe exit (and
    // release the native-module lock on Windows) before renaming staging.
    sink.exit(0);
  });

  process.on("uncaughtException", (error: unknown) => {
    console.error("[RuntimeProbeWorker] Uncaught exception:", error);
    process.exit(1);
  });
  process.on("unhandledRejection", (reason: unknown) => {
    console.error("[RuntimeProbeWorker] Unhandled rejection:", reason);
    process.exit(1);
  });
}

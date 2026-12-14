/**
 * Local AI Runtime — renderer IPC input schemas.
 *
 * Runtime status/install/remove are local component-management operations,
 * not hosted AI requests, so handlers use registerValidatedHandler (design
 * §20.3). The operationId and one-time consentToken are issued by the main
 * process in prepareInstall and bind the later install request to the exact
 * runtime/version/offer shown to the user (design §14.2).
 */
import { z } from "zod";
import { lazySchema } from "@/utils/lazySchema";
import {
  runtimeIdV2Schema,
  semverSchema,
} from "@/schemas/localAiRuntime";

const uuidSchema = z.string().uuid();

// Audit R07: the per-runtime operations accept EVERY runtime this app knows
// (v1 voice/embedding and the v2 catalog's grounding ids). A v1-only id list
// made status, prepare, install, update check and remove of the Computer Use
// components unreachable from the renderer.
const anyRuntimeIdSchema = runtimeIdV2Schema;

export const runtimeStatusInputSchema = lazySchema(() =>
  z.strictObject({ runtimeId: anyRuntimeIdSchema }),
);

export const runtimePrepareInstallInputSchema = lazySchema(() =>
  z.strictObject({ runtimeId: anyRuntimeIdSchema }),
);

export const runtimeInstallInputSchema = lazySchema(() =>
  z.strictObject({
    operationId: uuidSchema,
    runtimeId: anyRuntimeIdSchema,
    expectedRuntimeVersion: semverSchema,
    consentToken: uuidSchema,
  }),
);

export const runtimeCancelInputSchema = lazySchema(() =>
  z.strictObject({ operationId: uuidSchema }),
);

/** T07: only v2 catalog runtimes (ONNX runtime + grounding models) come in sets. */
export const runtimeInstallSetIdSchema = z.enum([
  "grounding-onnxruntime",
  "grounding-model-gui-actor-2b-int4",
  "grounding-model-gui-actor-2b-fp16",
]);

export const runtimePrepareInstallSetInputSchema = lazySchema(() =>
  z.strictObject({
    runtimeIds: z.array(runtimeInstallSetIdSchema).min(1).max(8),
  }),
);

export const runtimeInstallSetInputSchema = lazySchema(() =>
  z.strictObject({
    operationId: uuidSchema,
    consentToken: uuidSchema,
  }),
);

export const runtimeListGroupInputSchema = lazySchema(() =>
  z.strictObject({
    groupId: z.enum(["local-ai", "computer-use"]),
  }),
);

export const runtimeCheckUpdateInputSchema = lazySchema(() =>
  z.strictObject({ runtimeId: anyRuntimeIdSchema }),
);

export const runtimeRemoveInputSchema = lazySchema(() =>
  z.strictObject({
    runtimeId: anyRuntimeIdSchema,
    removeModels: z.boolean().default(false),
  }),
);

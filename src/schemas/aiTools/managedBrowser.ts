import { z } from "zod";
import { lazySchema } from "@/utils/lazySchema";
import { browserProxySelectionSchema } from "@/schemas/aiTools/browserProxy";
import {
  browserActionProgramSchema,
  type BrowserActionProgram,
} from "@/schemas/worker/managedBrowser";

/**
 * Managed-browser AI tool input schemas (technical design §15).
 *
 * Tool arguments are UNTRUSTED (model-generated). Every schema is strict and
 * carries the session id + page revision contract:
 *  - `session_id` is required for every tool after `browser_start_session`;
 *  - element references are valid only with the `page_revision` that produced
 *    them (FR-TOOL-002);
 *  - no tool accepts cookie values, filesystem paths, or proxy credentials.
 */

const REF_REVISION_ACTION_TYPES = new Set([
  "click",
  "fill",
  "select",
  "hover",
  "clear",
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function promoteAliasField(
  source: Record<string, unknown>,
  canonicalKey: string,
  aliasKey: string
): Record<string, unknown> {
  if (source[canonicalKey] !== undefined || !(aliasKey in source)) {
    return source;
  }
  const cloned = { ...source };
  const aliasVal = cloned[aliasKey];
  delete cloned[aliasKey];
  if (aliasVal !== undefined) {
    cloned[canonicalKey] = aliasVal;
  }
  return cloned;
}

function normalizeActionChildren(
  items: unknown,
  defaultPageRevision: number | undefined,
  depth: number
): unknown[] | undefined {
  if (!Array.isArray(items)) {
    return undefined;
  }
  return items.map((child) =>
    normalizeBrowserActionNode(child, defaultPageRevision, depth + 1)
  );
}

function normalizeRefActionRevision(
  rawAction: Record<string, unknown>,
  defaultPageRevision: number | undefined
): Record<string, unknown> {
  const next = promoteAliasField(rawAction, "pageRevision", "page_revision");
  if (next.pageRevision === undefined && defaultPageRevision !== undefined) {
    return { ...next, pageRevision: defaultPageRevision };
  }
  return next;
}

function normalizeIfAction(
  rawAction: Record<string, unknown>,
  defaultPageRevision: number | undefined,
  depth: number
): Record<string, unknown> {
  const nextThen = normalizeActionChildren(
    rawAction.then,
    defaultPageRevision,
    depth
  );
  const nextElse = normalizeActionChildren(
    rawAction.else,
    defaultPageRevision,
    depth
  );
  if (nextThen === undefined && nextElse === undefined) {
    return rawAction;
  }
  return {
    ...rawAction,
    ...(nextThen !== undefined ? { then: nextThen } : {}),
    ...(nextElse !== undefined ? { else: nextElse } : {}),
  };
}

function normalizeRepeatAction(
  rawAction: Record<string, unknown>,
  defaultPageRevision: number | undefined,
  depth: number
): Record<string, unknown> {
  const next = promoteAliasField(rawAction, "maxIterations", "max_iterations");
  const nextBody = normalizeActionChildren(
    rawAction.body,
    defaultPageRevision,
    depth
  );
  return nextBody !== undefined ? { ...next, body: nextBody } : next;
}

/**
 * Hydrate omitted per-action `pageRevision` from top-level `page_revision`
 * (and normalize common snake_case timing/revision keys) before validating
 * against the strict worker `browserActionProgramSchema`.
 */
function normalizeBrowserActionNode(
  rawAction: unknown,
  defaultPageRevision: number | undefined,
  depth: number
): unknown {
  if (!isPlainRecord(rawAction) || depth > 10) {
    return rawAction;
  }
  const actionType = rawAction.type;
  if (
    typeof actionType === "string" &&
    REF_REVISION_ACTION_TYPES.has(actionType)
  ) {
    return normalizeRefActionRevision(rawAction, defaultPageRevision);
  }
  if (actionType === "wait_for") {
    return promoteAliasField(rawAction, "timeoutMs", "timeout_ms");
  }
  if (actionType === "if") {
    return normalizeIfAction(rawAction, defaultPageRevision, depth);
  }
  if (actionType === "repeat") {
    return normalizeRepeatAction(rawAction, defaultPageRevision, depth);
  }
  return rawAction;
}

function normalizeBrowserRunActionsInput(raw: unknown): unknown {
  if (!isPlainRecord(raw)) {
    return raw;
  }
  const topRevision = raw.page_revision;
  const defaultPageRevision =
    typeof topRevision === "number" &&
    Number.isInteger(topRevision) &&
    topRevision > 0
      ? topRevision
      : undefined;

  if (!isPlainRecord(raw.program) || !Array.isArray(raw.program.actions)) {
    return raw;
  }

  return {
    ...raw,
    program: {
      ...raw.program,
      actions: raw.program.actions.map((action) =>
        normalizeBrowserActionNode(action, defaultPageRevision, 0)
      ),
    },
  };
}

const sessionIdSchema = z
  .string()
  .min(8)
  .max(64)
  .regex(/^mb_[A-Za-z0-9_-]+$/, "session_id must be an opaque mb_ token");

/** Navigation targets must be http(s); file:/data:/javascript: are rejected. */
const httpUrlSchema = z
  .string()
  .url()
  .max(2048)
  .refine(
    (value) => {
      try {
        const protocol = new URL(value).protocol;
        return protocol === "https:" || protocol === "http:";
      } catch {
        return false;
      }
    },
    { message: "url must be an http(s) URL" }
  );

export const browserStartSessionToolSchema = lazySchema(() =>
  z.strictObject({
    account_id: z.number().int().positive().optional(),
    purpose: z.string().min(1).max(300),
    requested_start_url: z.string().url().max(2048).optional(),
    // PRD P-FR-01: optional proxy choice; validated in the main process
    // (the model can never supply host/port/credentials).
    proxy: browserProxySelectionSchema().optional(),
  })
);

export const browserGetStatusToolSchema = lazySchema(() =>
  z.strictObject({
    session_id: sessionIdSchema,
  })
);

export const browserObserveToolSchema = lazySchema(() =>
  z.strictObject({
    session_id: sessionIdSchema,
  })
);

export const browserNavigateToolSchema = lazySchema(() =>
  z.strictObject({
    session_id: sessionIdSchema,
    url: httpUrlSchema,
    page_revision: z.number().int().positive().optional(),
  })
);

export interface BrowserRunActionsToolInput {
  session_id: string;
  page_revision: number;
  program: BrowserActionProgram;
}

export const browserRunActionsToolSchema = lazySchema(
  (): z.ZodType<BrowserRunActionsToolInput, unknown> =>
    z.preprocess(
      normalizeBrowserRunActionsInput,
      z.strictObject({
        session_id: sessionIdSchema,
        page_revision: z.number().int().positive(),
        program: browserActionProgramSchema,
      })
    )
);

export const browserCaptureScreenshotToolSchema = lazySchema(() =>
  z.strictObject({
    session_id: sessionIdSchema,
  })
);

export const browserRequestHandoffToolSchema = lazySchema(() =>
  z.strictObject({
    session_id: sessionIdSchema,
    reason: z.string().max(64).optional(),
  })
);

export const browserResumeAfterHandoffToolSchema = lazySchema(() =>
  z.strictObject({
    session_id: sessionIdSchema,
  })
);

export const browserClearCacheToolSchema = lazySchema(() =>
  z.strictObject({
    session_id: sessionIdSchema,
    confirmation_id: z.string().min(8).max(96),
  })
);

export const browserStopSessionToolSchema = lazySchema(() =>
  z.strictObject({
    session_id: sessionIdSchema,
    reason: z.enum(["user_stop", "cancelled"]).optional(),
  })
);

export const browserEvaluateScriptToolSchema = lazySchema(() =>
  z.strictObject({
    session_id: sessionIdSchema,
    /** Exact page-context JavaScript. NEVER executed as Node. */
    source: z.string().min(1).max(20_000),
    purpose: z.string().min(1).max(300),
    /** Declared expected output shape, shown in the approval (FR-SCRIPT-003). */
    expected_output: z.string().min(1).max(300),
    timeout_ms: z.number().int().min(100).max(10_000).optional(),
    page_revision: z.number().int().positive(),
  })
);

export type BrowserStartSessionToolInput = z.infer<
  ReturnType<typeof browserStartSessionToolSchema>
>;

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

const DEFAULT_WAIT_FOR_TIMEOUT_MS = 10_000;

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

function stripValidPositiveIntFields(
  source: Record<string, unknown>,
  keys: readonly string[]
): Record<string, unknown> {
  let cloned: Record<string, unknown> | null = null;
  for (const key of keys) {
    if (!(key in source)) {
      continue;
    }
    const val = source[key];
    if (
      val === undefined ||
      (typeof val === "number" && Number.isInteger(val) && val > 0)
    ) {
      cloned ??= { ...source };
      delete cloned[key];
    }
  }
  return cloned ?? source;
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

function normalizeRefAction(
  rawAction: Record<string, unknown>,
  actionType: string,
  defaultPageRevision: number | undefined
): Record<string, unknown> {
  let next = promoteAliasField(rawAction, "pageRevision", "page_revision");
  if (next.pageRevision === undefined && defaultPageRevision !== undefined) {
    next = { ...next, pageRevision: defaultPageRevision };
  }
  if (actionType === "select") {
    next = promoteAliasField(next, "expected_values", "expectedValues");
  }
  return next;
}

function normalizeWaitForAction(
  rawAction: Record<string, unknown>
): Record<string, unknown> {
  let next = stripValidPositiveIntFields(
    promoteAliasField(rawAction, "timeoutMs", "timeout_ms"),
    ["pageRevision", "page_revision"]
  );
  if (next.timeoutMs === undefined) {
    next = { ...next, timeoutMs: DEFAULT_WAIT_FOR_TIMEOUT_MS };
  }
  return next;
}

function normalizeIfAction(
  rawAction: Record<string, unknown>,
  defaultPageRevision: number | undefined,
  depth: number
): Record<string, unknown> {
  const cleaned = stripValidPositiveIntFields(rawAction, [
    "pageRevision",
    "page_revision",
  ]);
  const nextThen = normalizeActionChildren(
    cleaned.then,
    defaultPageRevision,
    depth
  );
  const nextElse = normalizeActionChildren(
    cleaned.else,
    defaultPageRevision,
    depth
  );
  if (nextThen === undefined && nextElse === undefined) {
    return cleaned;
  }
  return {
    ...cleaned,
    ...(nextThen !== undefined ? { then: nextThen } : {}),
    ...(nextElse !== undefined ? { else: nextElse } : {}),
  };
}

function normalizeRepeatAction(
  rawAction: Record<string, unknown>,
  defaultPageRevision: number | undefined,
  depth: number
): Record<string, unknown> {
  const cleaned = stripValidPositiveIntFields(
    promoteAliasField(rawAction, "maxIterations", "max_iterations"),
    ["pageRevision", "page_revision"]
  );
  const nextBody = normalizeActionChildren(
    cleaned.body,
    defaultPageRevision,
    depth
  );
  return nextBody !== undefined ? { ...cleaned, body: nextBody } : cleaned;
}

/**
 * Hydrate omitted per-action `pageRevision` from top-level `page_revision`,
 * wrap top-level `actions` into `program` when `program` is omitted, and
 * normalize common camelCase/snake_case keys before validating against the
 * strict worker `browserActionProgramSchema`.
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
    return normalizeRefAction(rawAction, actionType, defaultPageRevision);
  }
  if (actionType === "wait_for") {
    return normalizeWaitForAction(rawAction);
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
  let next = promoteAliasField(raw, "page_revision", "pageRevision");
  const topRevision = next.page_revision;
  const defaultPageRevision =
    typeof topRevision === "number" &&
    Number.isInteger(topRevision) &&
    topRevision > 0
      ? topRevision
      : undefined;

  if (next.program === undefined && "actions" in next) {
    const cloned = { ...next };
    const programObj: Record<string, unknown> = { actions: cloned.actions };
    delete cloned.actions;
    if ("intent" in cloned) {
      if (cloned.intent !== undefined) {
        programObj.intent = cloned.intent;
      }
      delete cloned.intent;
    }
    cloned.program = programObj;
    next = cloned;
  }

  if (!isPlainRecord(next.program) || !Array.isArray(next.program.actions)) {
    return next;
  }

  return {
    ...next,
    program: {
      ...next.program,
      actions: next.program.actions.map((action) =>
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
      z
        .strictObject({
          session_id: sessionIdSchema,
          page_revision: z.number().int().positive(),
          program: browserActionProgramSchema,
          intent: z.string().max(300).optional(),
        })
        .transform(({ intent, program, ...rest }) => ({
          ...rest,
          program:
            program.intent === undefined && intent !== undefined
              ? { ...program, intent }
              : program,
        }))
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
    reason: z.string().max(400).optional(),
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

// Text tool protocols can decode JSON-shaped descriptions (including "{}")
// into objects. Restore the text before applying the same length limit.
function normalizeScriptExpectedOutput(value: unknown): unknown {
  if (!isPlainRecord(value)) {
    return value;
  }
  try {
    return JSON.stringify(value);
  } catch {
    // Let the string validator reject non-serializable input.
    return value;
  }
}

export const browserEvaluateScriptToolSchema = lazySchema(() =>
  z.strictObject({
    session_id: sessionIdSchema,
    /** Exact page-context JavaScript. NEVER executed as Node. */
    source: z.string().min(1).max(20_000),
    purpose: z.string().min(1).max(300),
    /** Declared expected output shape, shown in the approval (FR-SCRIPT-003). */
    expected_output: z.preprocess(
      normalizeScriptExpectedOutput,
      z.string().min(1).max(300)
    ),
    timeout_ms: z.number().int().min(100).max(10_000).optional(),
    page_revision: z.number().int().positive(),
  })
);

export type BrowserStartSessionToolInput = z.infer<
  ReturnType<typeof browserStartSessionToolSchema>
>;

import { z } from 'zod'

/**
 * Workspace keys are derived by WorkspaceKeyService (`ws_<32-hex>`), while
 * test fixtures may use short alphanumeric/underscore/hyphen keys.
 */
const workspaceKeySchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[a-zA-Z0-9_-]+$/, 'workspaceKey has invalid characters')

/**
 * AI_WORKSPACE_SET request (ai-workspace-ipc.ts).
 *
 * `label` is the user's custom folder name and is STRICTLY a string or an
 * omitted field. An explicit `null` is rejected at the boundary, so renderer
 * callers must omit the key for an unnamed project (sidebar project actions
 * TODO-01) — the folder-name fallback then comes from the canonical path.
 *
 * `expectedWorkspaceKey` switches the binding to STRICT mode (TODO-02): the
 * folder must exist as a directory and resolve to exactly that key, else a
 * stable `project_folder_*` code is returned and nothing is written. Legacy
 * callers omit it and keep the tolerant null-key behavior.
 *
 * Pure zod: shared by the main-process handler and renderer-side contract
 * tests, so no test ever re-types this shape by hand.
 */
export const workspaceSetSchema = z.strictObject({
  conversationId: z.string(),
  rootPath: z.string(),
  label: z.string().optional(),
  expectedWorkspaceKey: workspaceKeySchema.optional(),
  inheritProjectApproval: z.boolean().optional(),
}).refine((value) => !value.inheritProjectApproval || !!value.expectedWorkspaceKey)

export type WorkspaceSetRequestPayload = z.infer<typeof workspaceSetSchema>

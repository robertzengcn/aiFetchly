import { z } from 'zod'

/**
 * AI_WORKSPACE_SET request (ai-workspace-ipc.ts).
 *
 * `label` is the user's custom folder name and is STRICTLY a string or an
 * omitted field. An explicit `null` is rejected at the boundary, so renderer
 * callers must omit the key for an unnamed project (sidebar project actions
 * TODO-01) — the folder-name fallback then comes from the canonical path.
 * Pure zod: shared by the main-process handler and renderer-side contract
 * tests, so no test ever re-types this shape by hand.
 */
export const workspaceSetSchema = z.strictObject({
  conversationId: z.string(),
  rootPath: z.string(),
  label: z.string().optional(),
})

export type WorkspaceSetRequestPayload = z.infer<typeof workspaceSetSchema>

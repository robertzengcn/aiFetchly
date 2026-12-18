/**
 * Pure intent helpers for durable memory tool calls.
 *
 * A prompt line is not enough: models often answer "I'll remember that" and
 * never call a tool, so the workspace folder memory count stays 0. These
 * helpers decide when the chat loop must force a memory save tool.
 *
 * No Node or Electron imports — safe for the renderer and the main process.
 */

export const SAVE_USER_MEMORY_TOOL_NAME = "save_user_memory";
export const LIST_USER_MEMORIES_TOOL_NAME = "list_user_memories";
export const DELETE_USER_MEMORY_TOOL_NAME = "delete_user_memory";

export const SAVE_WORKSPACE_MEMORY_TOOL_NAME = "save_workspace_memory";
export const LIST_WORKSPACE_MEMORIES_TOOL_NAME = "list_workspace_memories";
export const DELETE_WORKSPACE_MEMORY_TOOL_NAME = "delete_workspace_memory";

/** How many model rounds may be forced onto a memory save before giving up. */
export const MAX_MEMORY_SAVE_FORCE_ROUNDS = 2;

/**
 * Explicit request to persist a standing instruction.
 *
 * Matches "please remember that ...", "don't forget", "keep in mind",
 * "record this in memory", and the same asks in Chinese. Does not match
 * "what do you remember" or a bare file export ("record those articles to a
 * csv file") that never asks to remember.
 */
const MEMORY_SAVE_INTENT_RE =
  /\bplease\s+remember\b|\bremember\s+(?:that|this|to|it)\b|\bremember\s*:|\bdon'?t\s+forget\b|\bdo\s+not\s+forget\b|\bkeep\s+(?:this\s+|that\s+)?in\s+mind\b|\bmemorize\b|\b(?:save|store|add|update|record)\b(?:\s+\w+){0,8}\s+memor(?:y|ies)\b|\brecord\s+(?:that|this)\b|请记住|帮我记住|记下来|别忘了|不要忘记|记住这个|记住这条|帮我记一下|记住/u;

export function messageRequestsMemorySave(message: string): boolean {
  const text = message.trim();
  if (text.length === 0) return false;
  return MEMORY_SAVE_INTENT_RE.test(text);
}

export function isMemorySaveToolName(name: string): boolean {
  return (
    name === SAVE_USER_MEMORY_TOOL_NAME ||
    name === SAVE_WORKSPACE_MEMORY_TOOL_NAME
  );
}

export function isWorkspaceMemoryMutationToolName(name: string): boolean {
  return (
    name === SAVE_WORKSPACE_MEMORY_TOOL_NAME ||
    name === DELETE_WORKSPACE_MEMORY_TOOL_NAME
  );
}

/**
 * Which save tool the next model round must call.
 *
 * A bound workspace writes folder memory (`save_workspace_memory`) — that is
 * the count shown on the workspace folder. With no workspace, the personal
 * `save_user_memory` tool is used instead.
 */
export function selectForcedMemorySaveTool(input: {
  message: string;
  exposedToolNames: readonly string[];
  workspaceMemoryAvailable: boolean;
  alreadySaved: boolean;
}): string | null {
  if (input.alreadySaved) return null;
  if (!messageRequestsMemorySave(input.message)) return null;
  if (
    input.workspaceMemoryAvailable &&
    input.exposedToolNames.includes(SAVE_WORKSPACE_MEMORY_TOOL_NAME)
  ) {
    return SAVE_WORKSPACE_MEMORY_TOOL_NAME;
  }
  if (input.exposedToolNames.includes(SAVE_USER_MEMORY_TOOL_NAME)) {
    return SAVE_USER_MEMORY_TOOL_NAME;
  }
  return null;
}

/**
 * In-memory (not shown as a user bubble) nudge when the model answered a
 * remember request without calling a memory tool.
 */
export const MEMORY_SAVE_NUDGE_PROMPT =
  "The user asked you to remember or record a durable instruction, and it is not saved yet. " +
  "Call the memory save tool now, before any other work. " +
  "When this chat has a workspace, call save_workspace_memory — that is the folder memory the user sees. " +
  "Otherwise call save_user_memory. " +
  "Use a short stable title and self-contained content. " +
  "After the tool succeeds, continue the rest of the user's request. " +
  "Do not merely say you will remember it.";

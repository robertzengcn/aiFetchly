import {
  registerChatOrAiValidatedHandler,
} from "@/main-process/communication/_shared/registerValidatedHandler";
import { AI_CHAT_V2_TOOL_CALL_DETAIL } from "@/config/channellist";
import { aiChatToolCallDetailInputSchema } from "@/schemas/ipc/aiChatToolCallDetail";
import { lazySchema } from "@/utils/lazySchema";
import { AIChatV2Module } from "@/modules/AIChatV2Module";
import type { ChatV2ToolCallDetailView } from "@/entityTypes/aiChatV2Types";

/**
 * IPC surface for the tool-call detail popup (click a tool name in the chat
 * transcript to inspect the full persisted request parameters and result).
 *
 * Provider-aware gate: tool-call details belong to the chat surface, which is
 * usable with hosted AI OR a configured custom provider, so this handler uses
 * `registerChatOrAiValidatedHandler` (AI-enable checked BEFORE payload
 * parsing) instead of the hosted-only wrapper. Saved chat rows stay durable
 * when the gate is closed; this read surface is simply closed with them.
 *
 * Envelope contract (same as tool-result-ipc.ts): handlers return RAW DTO data
 * wrapped by the dispatcher as `data` in `{status:true,msg:"ok",data}`; a
 * failure is signaled by THROWING an Error whose message is a machine code —
 * never by returning a `{status:...}` object, which would be double-wrapped.
 */
function deny(code: string): never {
  throw new Error(code);
}

export function registerAiChatV2ToolDetailIpcHandlers(): void {
  registerChatOrAiValidatedHandler(
    AI_CHAT_V2_TOOL_CALL_DETAIL,
    lazySchema(() => aiChatToolCallDetailInputSchema),
    async (input): Promise<ChatV2ToolCallDetailView> => {
      const module = new AIChatV2Module();
      const detail = await module.getToolCallDetail(
        input.conversationId,
        input.toolCallId
      );
      if (!detail) deny("TOOL_CALL_NOT_FOUND");
      return detail;
    }
  );
}

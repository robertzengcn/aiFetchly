type AiChatScopeChangeHook = () => void;

/**
 * Breaks the import cycle between the chat v2 and workspace IPC modules.
 * The workspace module registers the hook while it is still evaluating;
 * the v2 reset calls it later, after both modules have finished loading.
 */
let scopeChangeHook: AiChatScopeChangeHook | null = null;

export function registerAiChatScopeChangeHook(
  hook: AiChatScopeChangeHook
): void {
  scopeChangeHook = hook;
}

export function runAiChatScopeChangeHook(): void {
  scopeChangeHook?.();
}

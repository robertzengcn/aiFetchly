import { ref } from "vue";

/** A sign-in rectangle in the chat. Finished cards keep the message they followed. */
export interface SignInRecord {
  requestId: string;
  conversationId: string;
  siteDomain: string;
  mode: "login" | "register" | "update";
  prefillUsername: string | null;
  submittedUsername?: string | null;
  submittedEmail?: string | null;
  hasSubmittedPassword?: boolean;
  reason?: string | null;
  passwordOnly: boolean;
  status: "open" | "saved" | "self";
  /** Transcript message the finished card sits after. Null stays at the tail. */
  anchorMessageId: string | null;
}

export const signInCardRecords = ref<SignInRecord[]>([]);

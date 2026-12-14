/**
 * Deterministic browser-action risk classification (technical design §15.4,
 * §17; PRD FR-P0-014).
 *
 * PURE function over sanitized action context — never over raw page content.
 * The classification is the SECURITY FLOOR: an LLM-asserted risk class can
 * only RAISE the result, never lower it.
 *
 *   read                 → auto (covered by session-level consent)
 *   reversible_write     → auto (session-level consent; ordinary form use)
 *   consequential_write  → ALWAYS user approval (publish/send/delete/follow/
 *                          upload/submit/… descriptors)
 *   local_data_delete    → ALWAYS user approval (cache clear)
 *   credential_or_security → HANDOFF (never automated, never in prompts)
 *   privileged_script    → reserved; the classifier never assigns it
 */

export type BrowserRiskClass =
  | "read"
  | "reversible_write"
  | "consequential_write"
  | "credential_or_security"
  | "local_data_delete"
  | "privileged_script";

export type BrowserRiskRouting = "auto" | "approval" | "handoff";

/** Sanitized action context (roles/name summaries/URL — never raw content). */
export interface BrowserActionContext {
  readonly actionType: string;
  readonly targetRole?: string | null;
  readonly targetName?: string | null;
  readonly url?: string | null;
  /** Model-asserted risk class — can only raise, never lower. */
  readonly modelAssertedRiskClass?: BrowserRiskClass | null;
}

export interface BrowserRiskAssessment {
  readonly riskClass: BrowserRiskClass;
  readonly requiresApproval: boolean;
  readonly routing: BrowserRiskRouting;
  readonly reasonCode: string;
}

const SEVERITY: Readonly<Record<BrowserRiskClass, number>> = {
  read: 0,
  reversible_write: 1,
  consequential_write: 2,
  local_data_delete: 2,
  credential_or_security: 3,
  privileged_script: 4,
};

/**
 * Action/name/url fragments that make a write CONSEQUENTIAL. Matched against
 * sanitized descriptors only (target name summary, program intent) — never
 * full page text.
 */
const CONSEQUENTIAL_PATTERN =
  /\b(publish|unpublish|post|send|delete|remove|follow|unfollow|upload|submit|subscribe|unsubscribe|buy|purchase|pay|checkout|donate|message|comment|reply|vote|share|retweet|tweet|withdraw|transfer)\b/i;

/** URLs that enter credential/security flows — always handoff territory. */
const CREDENTIAL_URL_PATTERN =
  /(login|log-in|log_in|signin|sign-in|sign_up|signup|password|passkey|\/auth\/|accounts\.|2fa|otp|mfa|recover|verify[-_]?identity)/i;

/**
 * Account-creation and plain sign-in pages the model may open. browser_sign_in
 * then signs in with saved credentials or shows the credential card and fills
 * the form. Password-reset, 2FA, passkey, and recovery URLs stay handoff even
 * when they also look like a login or signup link.
 */
const SIGN_IN_ENTRY_URL_PATTERN =
  /(signup|sign[-_]up|register|create[-_]?account|login|log[-_]?in|signin|sign[-_]?in)/i;

const CREDENTIAL_CHALLENGE_URL_PATTERN =
  /(password|passkey|2fa|otp|mfa|recover|verify[-_]?identity)/i;

const REDIRECT_PARAMETERS: ReadonlySet<string> = new Set([
  "next", "continue", "redirect", "redirect_uri", "redirect_url",
  "return_to", "return_url",
]);

function navigateRequiresCredentialHandoff(url: string): boolean {
  const parsed = URL.parse(url);
  if (!parsed) return CREDENTIAL_URL_PATTERN.test(url);

  const fragmentRoute = parsed.hash.match(/^#!?(\/[^?]*)/)?.[1] ?? "";
  const route = `${parsed.hostname}${parsed.pathname}${fragmentRoute}`;
  // Tracking values are opaque, even when they happen to contain "otp" or
  // "2fa". Named credential parameters and explicit redirect routes still
  // provide evidence of an actual security flow.
  for (const [name, value] of parsed.searchParams) {
    if (CREDENTIAL_CHALLENGE_URL_PATTERN.test(name)) return true;
    if (REDIRECT_PARAMETERS.has(name.toLowerCase()) && CREDENTIAL_CHALLENGE_URL_PATTERN.test(value)) {
      return true;
    }
  }
  if (
    SIGN_IN_ENTRY_URL_PATTERN.test(route) &&
    !CREDENTIAL_CHALLENGE_URL_PATTERN.test(route)
  ) {
    return false;
  }
  return CREDENTIAL_URL_PATTERN.test(route);
}

/** Field descriptors that identify credential/secret inputs. */
const CREDENTIAL_FIELD_PATTERN =
  /\b(password|passcode|passkey|otp|one[- ]?time|2fa|mfa|two[- ]?factor|verification code|security code|recovery (code|key|email|phone))\b/i;

const READ_ACTION_TYPES = new Set([
  "observe",
  "extract",
  "screenshot",
  "wait_for",
  "scroll",
  // P0-4: press_key is NOT a read — Enter submits forms; classification
  // falls through to the focused-element check below.
  "get_status",
  "request_handoff",
  "resume_after_handoff",
  "start_session",
  "stop_session",
]);

function maxClass(
  a: BrowserRiskClass,
  b: BrowserRiskClass
): BrowserRiskClass {
  return SEVERITY[b] > SEVERITY[a] ? b : a;
}

export class BrowserActionRiskClassifier {
  private readonly adapterEffects: readonly AdapterEffectDescriptor[];

  /**
   * TODO-MSB-012: adapter-owned effect descriptors refine classification -
   * an adapter marker match is CONSEQUENTIAL regardless of generic text
   * heuristics (a relabeled Publish button still matches).
   */
  public constructor(
    adapterEffects: readonly AdapterEffectDescriptor[] = DEFAULT_PILOT_EFFECTS
  ) {
    this.adapterEffects = adapterEffects;
  }

  /** The adapter effect a resolved target name matches, if any. */
  public matchAdapterEffect(
    targetName: string | null | undefined
  ): { effectId: string; previewKey: string } | null {
    if (!targetName) {
      return null;
    }
    const lower = targetName.toLowerCase();
    for (const effect of this.adapterEffects) {
      if (
        effect.targetNameMarkers.some((marker) =>
          lower.includes(marker.toLowerCase())
        )
      ) {
        return { effectId: effect.effectId, previewKey: effect.previewKey };
      }
    }
    return null;
  }

  /**
   * Classify one action context. Deterministic; the model's asserted class
   * (when provided) can only RAISE the severity (§15.4).
   */
  public classify(context: BrowserActionContext): BrowserRiskAssessment {
    let riskClass: BrowserRiskClass;
    let reasonCode: string;

    switch (context.actionType) {
      case "navigate":
        if (context.url && navigateRequiresCredentialHandoff(context.url)) {
          riskClass = "credential_or_security";
          reasonCode = "credential_url";
        } else {
          riskClass = "read";
          reasonCode = "navigation_read";
        }
        break;
      case "clear_cache":
        riskClass = "local_data_delete";
        reasonCode = "local_cache_delete";
        break;
      // P0-4: press_key (Enter submits), clear, hover (can trigger
      // navigation/modals), go_back and reload are consequential by
      // default — the focused-element context is unknown to the model.
      case "press_key":
      case "clear":
      case "hover":
      case "go_back":
      case "reload":
        riskClass = "consequential_write";
        reasonCode = "side_effect_unverifiable";
        break;
      case "click":
      case "select":
        if (this.matchAdapterEffect(context.targetName)) {
          riskClass = "consequential_write";
          reasonCode = "adapter_effect";
        } else if (isConsequentialDescriptor(context.targetName)) {
          riskClass = "consequential_write";
          reasonCode = "consequential_descriptor";
        } else {
          riskClass = "reversible_write";
          reasonCode = "form_interaction";
        }
        break;
      case "fill":
        if (isCredentialField(context)) {
          riskClass = "credential_or_security";
          reasonCode = "credential_field";
        } else if (isConsequentialDescriptor(context.targetName)) {
          riskClass = "consequential_write";
          reasonCode = "consequential_descriptor";
        } else {
          riskClass = "reversible_write";
          reasonCode = "form_input";
        }
        break;
      case "run_actions":
        // Composite: the caller classifies each step; the program as a whole
        // is at least a reversible write.
        riskClass = "reversible_write";
        reasonCode = "composite_program";
        break;
      default:
        if (READ_ACTION_TYPES.has(context.actionType)) {
          riskClass = "read";
          reasonCode = "read_action";
        } else {
          // Unknown action types fail toward requiring consent.
          riskClass = "reversible_write";
          reasonCode = "unknown_action_type";
        }
    }

    // The model's assertion can only RAISE the class — never lower it.
    if (context.modelAssertedRiskClass) {
      const asserted = context.modelAssertedRiskClass;
      if (SEVERITY[asserted] > SEVERITY[riskClass]) {
        riskClass = asserted;
        reasonCode = `${reasonCode}_model_raised`;
      }
    }

    const routing: BrowserRiskRouting =
      riskClass === "credential_or_security"
        ? "handoff"
        : riskClass === "consequential_write" || riskClass === "local_data_delete"
          ? "approval"
          : "auto";

    return {
      riskClass,
      requiresApproval: routing !== "auto",
      routing,
      reasonCode,
    };
  }

  /**
   * Classify a structured action program and aggregate: the program's class
   * is the most severe step. `stepLabels` carries the sanitized per-step
   * descriptors (element name summaries / navigate URLs) in program order.
   */
  public classifyProgram(
    actions: ReadonlyArray<{
      readonly type: string;
      readonly targetName?: string | null;
      readonly targetRole?: string | null;
      readonly url?: string | null;
    }>,
    modelAssertedRiskClass?: BrowserRiskClass | null
  ): BrowserRiskAssessment {
    let worst: BrowserRiskAssessment = this.classify({
      actionType: "run_actions",
      modelAssertedRiskClass,
    });
    const reasons: string[] = [];
    for (const action of actions) {
      const step = this.classify({
        actionType: action.type,
        targetName: action.targetName ?? null,
        targetRole: action.targetRole ?? null,
        url: action.url ?? null,
        modelAssertedRiskClass: null,
      });
      if (SEVERITY[step.riskClass] > SEVERITY[worst.riskClass]) {
        worst = step;
        reasons.length = 0;
      }
      if (step.reasonCode === worst.reasonCode || reasons.length === 0) {
        if (step.requiresApproval && reasons.length < 8) {
          reasons.push(step.reasonCode);
        }
      }
    }
    return reasons.length > 0 ? { ...worst } : worst;
  }
}

/** Reviewed adapter effect descriptor consumed by the classifier. */
export interface AdapterEffectDescriptor {
  readonly effectId: string;
  readonly targetNameMarkers: readonly string[];
  readonly maxPerSession: number;
  readonly previewKey: string;
}

/** Pilot effect descriptors (YouTube adapter set, TODO-MSB-012). */
const DEFAULT_PILOT_EFFECTS: readonly AdapterEffectDescriptor[] = [
  {
    effectId: "youtube.publish_video",
    targetNameMarkers: ["publish"],
    maxPerSession: 3,
    previewKey: "managedBrowser.effects.publish_video",
  },
  {
    effectId: "youtube.upload",
    targetNameMarkers: ["upload"],
    maxPerSession: 3,
    previewKey: "managedBrowser.effects.upload",
  },
  {
    effectId: "youtube.comment",
    targetNameMarkers: ["comment"],
    maxPerSession: 10,
    previewKey: "managedBrowser.effects.comment",
  },
  {
    effectId: "youtube.reply",
    targetNameMarkers: ["reply"],
    maxPerSession: 20,
    previewKey: "managedBrowser.effects.reply",
  },
  {
    effectId: "youtube.delete",
    targetNameMarkers: ["delete", "remove"],
    maxPerSession: 3,
    previewKey: "managedBrowser.effects.delete",
  },
  {
    effectId: "youtube.subscribe",
    targetNameMarkers: ["subscribe"],
    maxPerSession: 5,
    previewKey: "managedBrowser.effects.subscribe",
  },
];

function isConsequentialDescriptor(value: string | null | undefined): boolean {
  if (!value) {
    return false;
  }
  return CONSEQUENTIAL_PATTERN.test(value);
}

function isCredentialField(context: BrowserActionContext): boolean {
  const name = context.targetName ?? "";
  const role = context.targetRole ?? "";
  return (
    CREDENTIAL_FIELD_PATTERN.test(name) ||
    CREDENTIAL_FIELD_PATTERN.test(role) ||
    // Password roles surface as masked inputs regardless of the label.
    /\b(password|secret)\b/i.test(role)
  );
}

/** Process-wide default (pure — cheap to construct). */
let defaultClassifier: BrowserActionRiskClassifier | null = null;

export function getDefaultBrowserActionRiskClassifier(): BrowserActionRiskClassifier {
  if (!defaultClassifier) {
    defaultClassifier = new BrowserActionRiskClassifier();
  }
  return defaultClassifier;
}

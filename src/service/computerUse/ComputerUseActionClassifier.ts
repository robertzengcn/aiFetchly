/**
 * Host-side trusted action classification (audit F06, CU-PERM-03/04/07).
 *
 * The model/plugin-supplied action class is only a LOWER bound: this
 * classifier inspects the actual gesture — key chord, typed text, and the
 * target's accessible name — and assigns the effective class from host
 * policy. A caller labelling a save/close/delete/overwrite gesture
 * "within_task" cannot downgrade it; observed screen text is never used to
 * EXPAND authority (that direction stays with the task authority).
 */
import type {
  ComputerUseActionClass,
  ComputerUseActionRequest,
} from "@/entityTypes/computerUseTypes";

const CLASS_RANK: Record<ComputerUseActionClass, number> = {
  read_only: 0,
  within_task: 1,
  confirmation_required: 2,
  consequential: 3,
};

/** Rank of a class (higher is stricter); used for pre-dispatch revalidation (audit B03). */
export function actionClassRank(value: ComputerUseActionClass): number {
  return CLASS_RANK[value];
}

/** Trusted context the classifier binds a pointer action to (audit B03). */
export interface ActionClassificationContext {
  /**
   * The accessibility element under the resolved target point in the CURRENT
   * observation. Geometry is host-trusted; role/name are untrusted text used
   * only to ESCALATE, never to expand authority.
   */
  readonly element?: { readonly role: string; readonly name: string };
  /** An exact-request task approval is active: the user approved this action. */
  readonly exactApproval?: boolean;
}

/** Pointer gestures that activate a control (scroll/move only navigate). */
const ACTIVATING_POINTER_KINDS: ReadonlySet<ComputerUseActionRequest["actionKind"]> = new Set([
  "click",
  "double_click",
  "right_click",
]);

/**
 * Accessible names/roles whose activation can save, share, delete, overwrite
 * or close — consequential whatever the caller labelled the gesture.
 */
const DESTRUCTIVE_CONTROL_PATTERN =
  /\b(save|save as|don'?t save|share|delete|remove duplicates|overwrite|replace all|close)\b|保存|另存为|共享|删除|移除重复|覆盖|全部替换|关闭/i;

/** Patterns that make a gesture consequential regardless of its label. */
const CONSEQUENTIAL_KEY_PATTERNS: ReadonlyArray<{
  key: string;
  modifiers: readonly string[];
}> = [
  // Save / Save As
  { key: "s", modifiers: ["Ctrl"] },
  { key: "s", modifiers: ["Cmd"] },
  // Close window/workbook
  { key: "w", modifiers: ["Ctrl"] },
  { key: "w", modifiers: ["Cmd"] },
  // Delete
  { key: "delete", modifiers: [] },
  { key: "backspace", modifiers: ["Shift"] },
  { key: "f4", modifiers: ["Alt"] },
  // Print (irreversible external side effect)
  { key: "p", modifiers: ["Ctrl"] },
];

/** Typed-text openings that act like commands, not data. */
const CONSEQUENTIAL_TEXT_PREFIXES = [
  "=cmd",
  "=powershell",
  "reg ",
  "del ",
  "rm ",
  "format ",
];

/** Confirmation-needed gestures: risky but reversible within the task. */
const CONFIRMATION_TEXT_MARKERS = [
  "remove duplicates",
  "删除重复项",
  "overwrite",
  "覆盖",
  "replace all",
  "全部替换",
];

function normalizeChord(request: ComputerUseActionRequest): {
  key: string;
  modifiers: Set<string>;
} | null {
  if (request.actionKind === "key" || request.actionKind === "hotkey") {
    if (!request.key) return null;
    return {
      key: request.key.toLowerCase(),
      modifiers: new Set((request.modifiers ?? []).map((m) => m.toLowerCase())),
    };
  }
  return null;
}

/**
 * Classify from the gesture itself, bound to trusted context (audit B03).
 *
 * Key/text gestures are pattern-checked. A drag confirms. A pointer gesture
 * that ACTIVATES a control is never `within_task` on its own: a destructive
 * control under the point is `consequential` whatever the caller says; an
 * exact scoped user approval binds the click to the task (`within_task`);
 * anything else needs confirmation. Scroll/move only navigate and stay
 * `within_task`. The supervisor re-runs this immediately before dispatch so
 * an escalated class never rides an earlier authorization.
 */
export function classifyActionClass(
  request: ComputerUseActionRequest,
  context: ActionClassificationContext = {}
): ComputerUseActionClass {
  const chord = normalizeChord(request);
  if (chord) {
    return classifyChord(chord);
  }
  if (request.actionKind === "type_text" && request.text) {
    return classifyTypedText(request.text);
  }
  if (request.actionKind === "drag") {
    // Drags can reorder/delete rows wholesale; confirm before dispatch.
    return "confirmation_required";
  }
  if (ACTIVATING_POINTER_KINDS.has(request.actionKind)) {
    return classifyActivation(context);
  }
  return "within_task";
}

function classifyChord(chord: { key: string; modifiers: Set<string> }): ComputerUseActionClass {
  const matches = CONSEQUENTIAL_KEY_PATTERNS.some((pattern) => {
    if (chord.key !== pattern.key.toLowerCase()) return false;
    return pattern.modifiers.every((m) => chord.modifiers.has(m.toLowerCase()));
  });
  return matches ? "consequential" : "within_task";
}

function classifyTypedText(text: string): ComputerUseActionClass {
  const lower = text.toLowerCase();
  if (CONSEQUENTIAL_TEXT_PREFIXES.some((p) => lower.startsWith(p))) {
    return "consequential";
  }
  if (CONFIRMATION_TEXT_MARKERS.some((m) => lower.includes(m))) {
    return "confirmation_required";
  }
  return "within_task";
}

/** A control that can save/share/delete/overwrite is consequential whatever the caller says. */
function classifyActivation(context: ActionClassificationContext): ComputerUseActionClass {
  if (context.element && DESTRUCTIVE_CONTROL_PATTERN.test(context.element.name)) {
    return "consequential";
  }
  return context.exactApproval === true ? "within_task" : "confirmation_required";
}

/** The stricter (higher-rank) of the caller label and the host class wins. */
export function mergeActionClasses(
  callerClass: ComputerUseActionClass,
  hostClass: ComputerUseActionClass
): ComputerUseActionClass {
  return CLASS_RANK[hostClass] > CLASS_RANK[callerClass]
    ? hostClass
    : callerClass;
}

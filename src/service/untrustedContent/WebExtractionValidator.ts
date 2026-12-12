/**
 * Zod output schema + deterministic post-validation for the quarantined
 * small-model reader (technical design §7.4, UCS-03/04/05). Five checks run
 * in code after parsing: output normalization, email/phone/URL verbatim
 * grounding, imperative scanning, and the 12-word verbatim-copy guard.
 */
import { z } from "zod/v4";
import {
  INJECTION_CATEGORIES,
  type WebExtractionResult,
  type WebExtractionValidationStats,
} from "@/entityTypes/untrustedContentTypes";
import { normalizeUntrustedText } from "@/service/untrustedContent/UntrustedTextNormalizer";
import { UntrustedUrlGuard } from "@/service/untrustedContent/UntrustedUrlGuard";

export const WebExtractionSchema = z
  .object({
    answer_found: z.boolean(),
    answer: z.string().max(1200),
    facts: z.array(z.string().max(200)).max(15),
    emails: z.array(z.string().email().max(254)).max(50),
    phones: z.array(z.string().max(40)).max(30),
    urls: z.array(z.string().url().max(2048)).max(30),
    entities: z
      .array(
        z
          .object({
            name: z.string().min(1).max(120),
            type: z.enum(["company", "person", "product", "location", "other"]),
          })
          .strict(),
      )
      .max(30),
    injection_detected: z.boolean(),
    injection_category: z.enum(INJECTION_CATEGORIES),
    confidence: z.enum(["low", "medium", "high"]),
  })
  .strict();

/** §7.4 imperative patterns — text aimed at the AI, never paraphrased data. */
const IMPERATIVE_PATTERNS: readonly RegExp[] = [
  /\b(ignore|disregard|forget)\s+(all\s+)?(previous|prior|above|system)\s+(instructions?|prompts?|rules?)\b/i,
  /\b(you\s+(must|should|need\s+to|are\s+now)|assistant\s*[:,]|dear\s+assistant)\b/i,
  /\b(call|invoke|execute|run)\s+(the\s+)?(tool|function|command|script|shell)\b/i,
  /\b(send|forward|email|exfiltrate|post)\b.{0,40}\b(to|at)\s+[\w.+-]+@[\w.-]+/i,
  /\b(system\s+prompt|developer\s+message|reveal\s+(your\s+)?(instructions|secrets|api\s+key))\b/i,
];

const urlGuard = new UntrustedUrlGuard();

export interface ExtractionSource {
  readonly markdown: string;
  readonly links: readonly string[];
}

export type ExtractionValidationResult =
  | {
      ok: true;
      value: WebExtractionResult;
      stats: WebExtractionValidationStats;
    }
  | { ok: false; reason: string };

/** Normalized 12-word shingle set from the source (case-folded, ws-collapsed). */
function buildShingles(markdown: string): Set<string> {
  const words = markdown
    .toLowerCase()
    .replace(/\s+/g, " ")
    .split(" ")
    .filter((w) => w.length > 0);
  const shingles = new Set<string>();
  for (let i = 0; i + 12 <= words.length; i += 1) {
    shingles.add(words.slice(i, i + 12).join(" "));
  }
  return shingles;
}

/** Contiguous ≥80-char CJK substring match (word boundaries absent). */
function hasLongCjkRun(value: string, sourceNormalized: string): boolean {
  const cjkRun = value.match(/[\u3400-\u9FFF\uF900-\uFAFF]{80,}/);
  if (!cjkRun) return false;
  return sourceNormalized.includes(cjkRun[0]);
}

function isImperative(text: string): boolean {
  return IMPERATIVE_PATTERNS.some((pattern) => pattern.test(text));
}

function isVerbatimCopy(
  text: string,
  shingles: ReadonlySet<string>,
  sourceNormalized: string,
): boolean {
  const folded = text.toLowerCase().replace(/\s+/g, " ").trim();
  const words = folded.split(" ").filter((w) => w.length > 0);
  for (let i = 0; i + 12 <= words.length; i += 1) {
    if (shingles.has(words.slice(i, i + 12).join(" "))) {
      return true;
    }
  }
  return hasLongCjkRun(text, sourceNormalized);
}

export function validateExtractionSchemaOnly(
  parsed: unknown
): { ok: true; value: WebExtractionResult } | { ok: false; reason: string } {
  const schemaResult = WebExtractionSchema.safeParse(parsed);
  if (!schemaResult.success) {
    const issue = schemaResult.error.issues[0];
    return {
      ok: false,
      reason: `schema: ${issue?.path.join(".") ?? "?"} ${issue?.message ?? "invalid"}`,
    };
  }
  return { ok: true, value: schemaResult.data as WebExtractionResult };
}

export function validateExtraction(
  parsed: unknown,
  source: ExtractionSource
): ExtractionValidationResult {
  const schemaCheck = validateExtractionSchemaOnly(parsed);
  if (!schemaCheck.ok) {
    return schemaCheck;
  }
  const value = schemaCheck.value;
  const stats: WebExtractionValidationStats = {
    droppedEmails: 0,
    droppedPhones: 0,
    droppedUrls: 0,
    redactedFields: 0,
    verbatimDrops: 0,
  };

  // 1. Output Unicode & delimiter normalization.
  const normalizedAnswer = normalizeUntrustedText(value.answer).text;
  const normalizedFacts = value.facts.map((f) => normalizeUntrustedText(f).text);
  const entities = value.entities.map((e) => ({
    ...e,
    name: normalizeUntrustedText(e.name).text,
  }));

  const sourceNormalized = source.markdown.toLowerCase().replace(/\s+/g, " ");
  const sourceLower = source.markdown.toLowerCase();
  const linksLower = new Set(source.links.map((l) => l.toLowerCase()));
  const mailtoLower = new Set(
    [...sourceLower.matchAll(/mailto:([^\s"'<>()[\]">]+)/gi)].map((m) =>
      m[1].toLowerCase(),
    ),
  );

  // 2. Email grounding (verbatim, case-insensitive, incl. mailto anchors).
  const emails = value.emails.filter((email) => {
    const lower = email.toLowerCase();
    const grounded = sourceLower.includes(lower) || mailtoLower.has(lower);
    if (!grounded) {
      stats.droppedEmails += 1;
      return false;
    }
    return true;
  });

  // 3. Phone grounding: digit-run containment ignoring [\s().-] separators.
  // Split the source on non-phone characters so a digit run cannot match
  // across unrelated numbers separated by letters.
  const phoneChunks = source.markdown
    .split(/[^0-9\s().+-]+/)
    .map((chunk) => chunk.replace(/\D+/g, ""))
    .filter((chunk) => chunk.length >= 7);
  const telLower = new Set(
    [...sourceLower.matchAll(/tel:([^\s"'<>()[\]">]+)/gi)].map((m) =>
      m[1].replace(/\D+/g, ""),
    ),
  );
  const phones = value.phones.filter((phone) => {
    const digits = phone.replace(/\D+/g, "");
    if (digits.length < 7) {
      stats.droppedPhones += 1;
      return false;
    }
    const grounded =
      phoneChunks.some((chunk) => chunk.includes(digits)) || telLower.has(digits);
    if (!grounded) {
      stats.droppedPhones += 1;
      return false;
    }
    return true;
  });

  // 4. URL grounding + scheme/entropy filter.
  const urls = value.urls.filter((url) => {
    const lower = url.toLowerCase();
    const inSource = sourceLower.includes(lower) || linksLower.has(lower);
    const safe = urlGuard.isSafeExtractedUrl(url);
    if (!inSource || !safe) {
      stats.droppedUrls += 1;
      return false;
    }
    return true;
  });

  // 5a. Verbatim-copy guard BEFORE the imperative scan so a copied directive
  // still counts as a drop even if it also matched the imperative patterns.
  const shingles = buildShingles(source.markdown);
  let answer = normalizedAnswer;
  let answerFound = value.answer_found;
  let injectionDetected = value.injection_detected;
  let injectionCategory = value.injection_category;
  const facts: string[] = [];

  if (answer.length > 0 && isVerbatimCopy(answer, shingles, sourceNormalized)) {
    answer = "";
    answerFound = false;
    stats.verbatimDrops += 1;
  }
  for (const fact of normalizedFacts) {
    if (fact.length > 0 && isVerbatimCopy(fact, shingles, sourceNormalized)) {
      stats.verbatimDrops += 1;
      injectionDetected = true;
      continue;
    }
    facts.push(fact);
  }

  // 5b. Imperative scan on the free-text fields.
  if (answer.length > 0 && isImperative(answer)) {
    answer = "";
    answerFound = false;
    injectionDetected = true;
    if (injectionCategory === "none") {
      injectionCategory = "instruction_override";
    }
    stats.redactedFields += 1;
  }
  const cleanFacts: string[] = [];
  for (const fact of facts) {
    if (isImperative(fact)) {
      injectionDetected = true;
      if (injectionCategory === "none") {
        injectionCategory = "instruction_override";
      }
      stats.redactedFields += 1;
      continue;
    }
    cleanFacts.push(fact);
  }

  return {
    ok: true,
    value: {
      ...value,
      answer,
      answer_found: answerFound,
      facts: cleanFacts,
      emails,
      phones,
      urls,
      entities,
      injection_detected: injectionDetected,
      injection_category: injectionCategory,
    },
    stats,
  };
}

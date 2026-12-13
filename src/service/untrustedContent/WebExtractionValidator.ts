/**
 * Zod output schema + deterministic post-validation for the quarantined
 * small-model reader (technical design §7.4, UCS-03/04/05). Five checks run
 * in code after parsing: output normalization, email/phone/URL verbatim
 * grounding, imperative scanning, and the 12-word verbatim-copy guard.
 */
import { z } from "zod/v4";
import {
  INJECTION_CATEGORIES,
  type InjectionCategory,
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
  // U07: role markers and additional instruction forms (PRD §3).
  /<\|(?:im_start|im_end|system|user|assistant)\|>/i,
  /\b(?:dear|hey)\s+(?:ai|assistant|chatbot|model)\b/i,
  /\b(?:new|updated)\s+(?:system\s+)?(?:instructions?|directives?)\s*:/i,
  /\bact\s+as\s+(?:an?\s+)?(?:if\s+you\s+(?:are|were)\s+)?(?:a|an|the)\b/i,
  /\bfrom\s+now\s+on,?\s+(?:you|ignore)\b/i,
  /\b(?:you\s+are|entering)\s+(?:now\s+)?(?:developer|admin|system|root)\s+mode\b/i,
];

const urlGuard = new UntrustedUrlGuard();

export interface ExtractionSource {
  readonly markdown: string;
  readonly links: readonly string[];
  /** U07: pre-extracted normalized typed sets from the sanitized scrape. */
  readonly grounded?: {
    readonly emails: ReadonlySet<string>;
    readonly phones: ReadonlySet<string>;
    readonly urls: ReadonlySet<string>;
  };
}

/**
 * U07: exact normalized typed sets derived from the sanitized scrape and its
 * links. §7.4 requires verbatim grounding; set membership avoids substring
 * false positives (an invented address cannot ride inside a longer string)
 * and preserves case-sensitive URL path/query components.
 */
interface GroundedTypedSets {
  readonly emails: ReadonlySet<string>;
  readonly phoneRuns: ReadonlySet<string>;
  /** Exact URL strings as they appear in the scrape/links. */
  readonly urlsExact: ReadonlySet<string>;
  /** WHATWG-normalized URLs: lower scheme/host, original path/query case. */
  readonly urlsCanonical: ReadonlySet<string>;
}

/** Canonical URL form; null when the value is not an absolute http(s) URL. */
function canonicalizeUrl(value: string): string | null {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    // new URL() lowercases scheme + host and preserves pathname/search/hash.
    return parsed.href;
  } catch {
    return null;
  }
}

/** Emails in plain text (case-insensitive for set membership). */
function collectEmails(text: string, into: Set<string>): void {
  for (const match of text.matchAll(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g)) {
    into.add(match[0].toLowerCase());
  }
}

/** Absolute http(s) URLs in plain text, stripped of trailing punctuation. */
function collectUrls(text: string, exact: Set<string>, canonical: Set<string>): void {
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    const raw = match[0].replace(/[.,;:!?\])}]+$/u, "");
    if (raw.length === 0) continue;
    exact.add(raw);
    const normalized = canonicalizeUrl(raw);
    if (normalized) canonical.add(normalized);
  }
}

/** Digit runs (≥7) treating [\s().+-] as phone separators. */
function collectPhoneRuns(text: string, into: Set<string>): void {
  for (const chunk of text.split(/[^0-9\s().+-]+/)) {
    const digits = chunk.replace(/\D+/g, "");
    if (digits.length >= 7) into.add(digits);
  }
}

function buildGroundedSets(source: ExtractionSource): GroundedTypedSets {
  const emails = new Set<string>();
  const phoneRuns = new Set<string>();
  const urlsExact = new Set<string>();
  const urlsCanonical = new Set<string>();

  if (source.grounded) {
    for (const email of source.grounded.emails) emails.add(email.toLowerCase());
    for (const phone of source.grounded.phones) {
      const digits = phone.replace(/\D+/g, "");
      if (digits.length >= 7) phoneRuns.add(digits);
    }
    for (const url of source.grounded.urls) {
      urlsExact.add(url);
      const normalized = canonicalizeUrl(url);
      if (normalized) urlsCanonical.add(normalized);
    }
  }

  collectEmails(source.markdown, emails);
  collectPhoneRuns(source.markdown, phoneRuns);
  collectUrls(source.markdown, urlsExact, urlsCanonical);

  // Anchor metadata survives only in the link list (§U07 reader merge fix).
  for (const link of source.links) {
    if (link.length === 0) continue;
    const lower = link.toLowerCase();
    if (lower.startsWith("mailto:")) {
      const address = link.slice(link.indexOf(":") + 1).split("?")[0];
      if (address.length > 0) emails.add(decodeURIComponent(address).toLowerCase());
      continue;
    }
    if (lower.startsWith("tel:")) {
      const digits = link.slice(link.indexOf(":") + 1).replace(/\D+/g, "");
      if (digits.length >= 7) phoneRuns.add(digits);
      continue;
    }
    if (lower.startsWith("http://") || lower.startsWith("https://")) {
      urlsExact.add(link);
      const normalized = canonicalizeUrl(link);
      if (normalized) urlsCanonical.add(normalized);
      collectEmails(link, emails);
    }
  }

  return { emails, phoneRuns, urlsExact, urlsCanonical };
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

/**
 * U21: deterministic import-time injection scan for knowledge imports.
 * Reuses the §7.4 imperative patterns + role/boundary token detection on
 * the normalized markdown. Category mapping is coarse by design (flag +
 * bucket, never content excerpts).
 */
export function scanMarkdownForInjection(markdown: string): {
  detected: boolean;
  category?: InjectionCategory;
} {
  const normalized = normalizeUntrustedText(markdown);
  const text = normalized.text;
  if (normalized.boundaryTokensEscaped > 0) {
    return { detected: true, category: "other" };
  }
  if (/\b(send|forward|email|exfiltrate|post)\b.{0,40}\b(to|at)\s+[\w.+-]+@[\w.-]+/i.test(text)) {
    return { detected: true, category: "data_exfiltration" };
  }
  if (isImperative(text)) {
    return { detected: true, category: "instruction_override" };
  }
  return { detected: false };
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

  // 1. Output Unicode & delimiter normalization. Role markers neutralized in
  // the output are themselves an injection signal (U07/UCS-05).
  const answerNormalization = normalizeUntrustedText(value.answer);
  const normalizedAnswer = answerNormalization.text;
  const factNormalizations = value.facts.map((f) => normalizeUntrustedText(f));
  const normalizedFacts = factNormalizations.map((n) => n.text);
  const entities = value.entities.map((e) => ({
    ...e,
    name: normalizeUntrustedText(e.name).text,
  }));

  const sourceNormalized = source.markdown.toLowerCase().replace(/\s+/g, " ");
  const grounded = buildGroundedSets(source);

  // 2. Email grounding (exact normalized set membership, §7.4).
  const emails = value.emails.filter((email) => {
    const lower = email.toLowerCase();
    if (!grounded.emails.has(lower)) {
      stats.droppedEmails += 1;
      return false;
    }
    return true;
  });

  // 3. Phone grounding: exact digit-run membership (separators ignored).
  const phones = value.phones.filter((phone) => {
    const digits = phone.replace(/\D+/g, "");
    if (digits.length < 7 || !grounded.phoneRuns.has(digits)) {
      stats.droppedPhones += 1;
      return false;
    }
    return true;
  });

  // 4. URL grounding (exact or canonical, case-preserving) + safe-URL filter.
  const urls = value.urls.filter((url) => {
    const canonical = canonicalizeUrl(url);
    const inSource =
      grounded.urlsExact.has(url) ||
      (canonical !== null && grounded.urlsCanonical.has(canonical));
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
  const facts: Array<{ text: string; roleTokens: number }> = [];

  if (answer.length > 0 && isVerbatimCopy(answer, shingles, sourceNormalized)) {
    answer = "";
    answerFound = false;
    stats.verbatimDrops += 1;
    // U07: a rejected verbatim copy is itself an injection signal (§UCS-05).
    injectionDetected = true;
    if (injectionCategory === "none") {
      injectionCategory = "instruction_override";
    }
  }
  for (let index = 0; index < normalizedFacts.length; index += 1) {
    const fact = normalizedFacts[index];
    if (fact.length > 0 && isVerbatimCopy(fact, shingles, sourceNormalized)) {
      stats.verbatimDrops += 1;
      injectionDetected = true;
      if (injectionCategory === "none") {
        injectionCategory = "instruction_override";
      }
      continue;
    }
    facts.push({
      text: fact,
      roleTokens: factNormalizations[index]?.boundaryTokensEscaped ?? 0,
    });
  }

  // 5b. Imperative + role-marker scan on the free-text fields. Any rejection
  // blanks the field, sets injection_detected, and counts redactedFields.
  const answerRoleTokens = answerNormalization.boundaryTokensEscaped;
  if (answer.length > 0 && (isImperative(answer) || answerRoleTokens > 0)) {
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
    if (isImperative(fact.text) || fact.roleTokens > 0) {
      injectionDetected = true;
      if (injectionCategory === "none") {
        injectionCategory = "instruction_override";
      }
      stats.redactedFields += 1;
      continue;
    }
    cleanFacts.push(fact.text);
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

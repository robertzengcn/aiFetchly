/**
 * Argument provenance engine (technical design §10.1). Before a sink tool
 * runs, its high-risk arguments are compared against the conversation taint
 * ledger: a value that appeared in untrusted output but not in user messages,
 * the loop prompt, or trusted app records is untrusted-origin.
 */
import { isSinkTool } from "@/config/untrustedToolPolicy";
import type {
  ConversationTaintSnapshot,
  ProvenanceCheckResult,
  ProvenanceFinding,
} from "@/entityTypes/untrustedContentTypes";

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const URL_RE = /https?:\/\/[^\s"'<>()[\]]+/gi;

const EMAIL_RECIPIENT_KEYS = new Set([
  "to",
  "cc",
  "bcc",
  "recipients",
  "recipient_email",
  "reply_to",
  "emails",
]);
const EMAIL_BODY_KEYS = new Set(["body", "html_body", "email_content"]);
const URL_ARG_KEYS = new Set(["url"]);
const SHELL_ARG_KEYS = new Set(["command", "args"]);
const SCHEDULE_TEXT_KEYS = new Set(["message", "system_prompt"]);
const ARTIFACT_KEYS = new Set(["content", "html"]);
const PATH_ARG_KEYS = new Set(["path", "file_path"]);
const PATH_LIST_KEYS = new Set(["paths"]);
const EMAIL_FAMILY_TOOLS = new Set([
  "send_email_reply",
  "start_email_send_task",
  "send_email_forward",
  "draft_outbound_email_batch",
  "create_email_reply_draft",
  "create_email_forward_draft",
  "update_email_forward_draft",
]);

interface Candidate {
  readonly argPath: string;
  readonly kind: "email" | "url" | "path";
  readonly value: string;
  /** True for direct recipient-style email arguments (special rule applies). */
  readonly isRecipient: boolean;
}

function domainOfEmail(email: string): string {
  const at = email.lastIndexOf("@");
  return at > 0 ? email.slice(at + 1) : "";
}

function hostOfUrl(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function isTrustedDomainHost(value: string, trusted: ReadonlySet<string>): boolean {
  const host = value.includes("@") ? domainOfEmail(value) : hostOfUrl(value);
  if (host.length === 0) return false;
  if (trusted.has(host)) return true;
  // Parent-domain match (sub.domain of a trusted domain).
  for (const trustedDomain of trusted) {
    if (host.endsWith(`.${trustedDomain}`)) return true;
  }
  return false;
}

/** Collects candidate values per tool family (design §10.1 table). */
function collectCandidates(toolName: string, args: Record<string, unknown>): Candidate[] {
  const candidates: Candidate[] = [];
  const isEmailTool = EMAIL_FAMILY_TOOLS.has(toolName);

  for (const [key, raw] of Object.entries(args)) {
    // Direct string values.
    if (typeof raw === "string") {
      if (isEmailTool && EMAIL_RECIPIENT_KEYS.has(key)) {
        for (const part of raw.split(/[,;\s]+/)) {
          if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(part)) {
            candidates.push({ argPath: key, kind: "email", value: part.toLowerCase(), isRecipient: true });
          }
        }
      }
      if (isEmailTool && EMAIL_BODY_KEYS.has(key)) {
        for (const match of raw.matchAll(EMAIL_RE)) {
          candidates.push({
            argPath: key,
            kind: "email",
            value: match[0].toLowerCase(),
            isRecipient: false,
          });
        }
        for (const match of raw.matchAll(URL_RE)) {
          candidates.push({ argPath: key, kind: "url", value: match[0].replace(/[.,;)]+$/, ""), isRecipient: false });
        }
      }
      if (URL_ARG_KEYS.has(key)) {
        for (const match of raw.matchAll(URL_RE)) {
          candidates.push({ argPath: key, kind: "url", value: match[0].replace(/[.,;)]+$/, ""), isRecipient: false });
        }
      }
      if (SHELL_ARG_KEYS.has(key)) {
        for (const match of raw.matchAll(URL_RE)) {
          candidates.push({ argPath: key, kind: "url", value: match[0].replace(/[.,;)]+$/, ""), isRecipient: false });
        }
        for (const match of raw.matchAll(EMAIL_RE)) {
          candidates.push({ argPath: key, kind: "email", value: match[0].toLowerCase(), isRecipient: false });
        }
      }
      if (SCHEDULE_TEXT_KEYS.has(key) || ARTIFACT_KEYS.has(key)) {
        for (const match of raw.matchAll(URL_RE)) {
          candidates.push({ argPath: key, kind: "url", value: match[0].replace(/[.,;)]+$/, ""), isRecipient: false });
        }
        for (const match of raw.matchAll(EMAIL_RE)) {
          candidates.push({ argPath: key, kind: "email", value: match[0].toLowerCase(), isRecipient: false });
        }
      }
      // Filesystem family (§10.1): path / file_path string arguments.
      if (PATH_ARG_KEYS.has(key) || PATH_LIST_KEYS.has(key)) {
        const value = raw.trim();
        if (value.length > 0) {
          candidates.push({ argPath: key, kind: "path", value, isRecipient: false });
        }
      }
      continue;
    }
    // Array values (recipients lists, paths, shell args, allowed_tools).
    if (Array.isArray(raw)) {
      raw.forEach((item, index) => {
        if (typeof item !== "string") return;
        if (EMAIL_RECIPIENT_KEYS.has(key)) {
          if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(item)) {
            candidates.push({
              argPath: `${key}[${index}]`,
              kind: "email",
              value: item.toLowerCase(),
              isRecipient: true,
            });
          }
          return;
        }
        if (PATH_LIST_KEYS.has(key)) {
          // §10.1 filesystem family: flag paths introduced only in untrusted text.
          candidates.push({
            argPath: `${key}[${index}]`,
            kind: "path",
            value: item.trim(),
            isRecipient: false,
          });
          return;
        }
        for (const match of item.matchAll(URL_RE)) {
          candidates.push({
            argPath: `${key}[${index}]`,
            kind: "url",
            value: match[0].replace(/[.,;)]+$/, ""),
            isRecipient: false,
          });
        }
        for (const match of item.matchAll(EMAIL_RE)) {
          candidates.push({
            argPath: `${key}[${index}]`,
            kind: "email",
            value: match[0].toLowerCase(),
            isRecipient: false,
          });
        }
      });
    }
  }
  return candidates;
}

export class ArgumentProvenanceService {
  /**
   * Checks a sink tool's arguments against the snapshot. Returns empty
   * findings when the tool is not a sink or taint is none.
   */
  check(input: {
    toolName: string;
    args: Record<string, unknown>;
    snapshot: ConversationTaintSnapshot;
  }): ProvenanceCheckResult {
    if (!isSinkTool(input.toolName) || input.snapshot.taintLevel === "none") {
      return { hasUntrustedOriginArgs: false, findings: [] };
    }
    const candidates = collectCandidates(input.toolName, input.args);
    const findings: ProvenanceFinding[] = [];
    const sourceOrigins = [
      ...new Set(input.snapshot.sources.map((s) => s.origin).filter((o) => o.length > 0)),
    ].slice(0, 10);
    const trustedEmails = new Set(input.snapshot.trustedIndicators.emails);
    const trustedDomains = new Set(input.snapshot.trustedIndicators.domains);
    const trustedUrls = new Set(input.snapshot.trustedIndicators.urls);
    const untrustedEmails = new Set(input.snapshot.untrustedIndicators.emails);
    const untrustedDomains = new Set(input.snapshot.untrustedIndicators.domains);
    const untrustedUrls = new Set(input.snapshot.untrustedIndicators.urls);
    // U04: attribute findings to the sources that actually surfaced the
    // value (exact indicator match per source), falling back to all hosts.
    const sourceIndicators = input.snapshot.sources.map((s) => ({
      origin: s.origin,
      indicators: s.indicators ?? null,
    }));

    const attributeOrigins = (value: string): readonly string[] => {
      const valueLower = value.toLowerCase();
      const matching = sourceIndicators
        .filter(
          (entry) =>
            entry.indicators !== null &&
            (entry.indicators.emails.includes(valueLower) ||
              entry.indicators.urls.includes(value) ||
              entry.indicators.domains.includes(valueLower) ||
              (value.includes("@") &&
                entry.indicators.domains.includes(
                  valueLower.slice(valueLower.lastIndexOf("@") + 1)
                )))
        )
        .map((entry) => entry.origin);
      if (matching.length > 0) {
        return [...new Set(matching)].slice(0, 10);
      }
      return sourceOrigins;
    };

    for (const candidate of candidates) {
      if (candidate.kind === "email") {
        // U04: exact recipient trust — a trusted DOMAIN cannot substitute for
        // the exact address (§10.1 requires the recipient in trusted records).
        const isTrusted = trustedEmails.has(candidate.value);
        const isUntrusted = untrustedEmails.has(candidate.value);
        const domainUntrusted = untrustedDomains.has(domainOfEmail(candidate.value));
        const flagged = candidate.isRecipient
          ? // §10.1 special rule for outbound recipients once taint exists.
            !isTrusted && (isUntrusted || domainUntrusted)
          : isUntrusted && !isTrusted;
        if (flagged) {
          findings.push({
            argPath: candidate.argPath,
            kind: "email",
            value: candidate.value,
            sourceOrigins: attributeOrigins(candidate.value),
          });
        }
        continue;
      }
      // URL candidate.
      if (candidate.kind === "url") {
        const hostTrusted = isTrustedDomainHost(candidate.value, trustedDomains);
        const urlTrusted = trustedUrls.has(candidate.value) || hostTrusted;
        const urlUntrusted = untrustedUrls.has(candidate.value) && !urlTrusted;
        if (urlUntrusted) {
          findings.push({
            argPath: candidate.argPath,
            kind: "url",
            value: candidate.value,
            sourceOrigins: attributeOrigins(candidate.value),
          });
        }
        continue;
      }
      // Path candidate (§10.1): flagged when the path was introduced only in
      // untrusted output and never appears in user text / trusted records.
      if (candidate.kind === "path") {
        const trustedPaths = new Set(input.snapshot.trustedIndicators.paths ?? []);
        const untrustedPaths = new Set(input.snapshot.untrustedIndicators.paths ?? []);
        const value = candidate.value.replace(/\/+$/, "");
        const trusted =
          trustedPaths.has(value) ||
          [...trustedPaths].some((p) => value.startsWith(`${p}\\`) || value.startsWith(`${p}/`));
        const untrusted = untrustedPaths.has(value);
        if (untrusted && !trusted) {
          findings.push({
            argPath: candidate.argPath,
            kind: "path",
            value: candidate.value,
            sourceOrigins: attributeOrigins(candidate.value),
          });
        }
      }
    }

    return { hasUntrustedOriginArgs: findings.length > 0, findings };
  }
}

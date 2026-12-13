/**
 * Deterministic contact fast path (technical design §7.2, UCS-07). Extracts
 * emails, phones, social/contact links, headings and the page title from an
 * already-scraped page with ZERO model calls. Counts as LOW taint.
 */
import { findPhoneNumbersInText } from "libphonenumber-js/max";
import { normalizeUntrustedText } from "@/service/untrustedContent/UntrustedTextNormalizer";

export interface DeterministicContactInput {
  readonly markdown: string;
  readonly title?: string;
  readonly links: readonly string[];
}

export interface DeterministicContactResult {
  readonly emails: readonly string[];
  readonly phones: readonly string[];
  readonly socialLinks: readonly string[];
  readonly contactLinks: readonly string[];
  readonly otherLinks: readonly string[];
  readonly headings: readonly string[];
  readonly title?: string;
  /** First substantive intro paragraph, bounded (U11 page-header parity). */
  readonly description?: string;
}

/**
 * Design §7.1 contact-only intent detector: purposes that ask ONLY for
 * contact coordinates route to the deterministic path even in extract mode.
 */
const CONTACT_INTENT_RE =
  /^\s*(get|find|extract|list)?\s*(contacts?|emails?|phones?|social|links?)(\s+(info|information|details|addresses|numbers|links?|emails?|phones?))*\s*$/i;

export function isContactIntentPurpose(purpose: string): boolean {
  return CONTACT_INTENT_RE.test(purpose);
}

/**
 * Resolve the quarantined-path routing: explicit contacts mode always wins;
 * extract mode with a contact-only purpose routes deterministically too.
 */
export function resolveContactsRouting(
  mode: "extract" | "contacts",
  purpose: string
): "extract" | "contacts" {
  if (mode === "contacts") return "contacts";
  return isContactIntentPurpose(purpose) ? "contacts" : "extract";
}

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

/** Asset filename shapes that masquerade as email addresses. */
const ASSET_EMAIL_RE =
  /\.(png|jpe?g|gif|svg|webp|ico|css|js|mjs|woff2?|ttf|mp4|webm)@|@2x\.|@3x\./i;

const PLACEHOLDER_DOMAINS = new Set([
  "example.com",
  "example.org",
  "example.net",
  "sentry.io",
  "wixpress.com",
  "yourdomain.com",
  "domain.com",
  "email.com",
]);

const SOCIAL_HOSTS = [
  "linkedin.com",
  "twitter.com",
  "x.com",
  "facebook.com",
  "instagram.com",
  "youtube.com",
  "tiktok.com",
  "github.com",
];

const CONTACT_PATHS = [
  "/contact",
  "/about",
  "/imprint",
  "/support",
  "/kontakt",
  "/ueber-uns",
  "/empresa",
  "/qui-sommes-nous",
  "/contacto",
  "/会社概要",
];

const MAX_EMAILS = 50;
const MAX_PHONES = 30;
const MAX_LINKS = 30;
const MAX_HEADINGS = 3;
const MAX_TITLE_CHARS = 200;
const MAX_HEADING_CHARS = 160;
const MAX_DESCRIPTION_CHARS = 500;
const MIN_DESCRIPTION_CHARS = 40;

function isSocialLink(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return SOCIAL_HOSTS.some(
      (social) => host === social || host.endsWith(`.${social}`),
    );
  } catch {
    return false;
  }
}

function isContactLink(url: string): boolean {
  try {
    const parsed = new URL(url);
    const pathname = parsed.pathname.toLowerCase().replace(/\/$/, "");
    return CONTACT_PATHS.some((candidate) => pathname.endsWith(candidate));
  } catch {
    return false;
  }
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

export class DeterministicContactExtractor {
  extract(input: DeterministicContactInput): DeterministicContactResult {
    const source = normalizeUntrustedText(input.markdown).text;

    // --- Emails (§7.2): RFC-5322-practical + mailto anchors, asset/placeholder filtered.
    const emails: string[] = [];
    const emailSeen = new Set<string>();
    for (const match of source.matchAll(EMAIL_RE)) {
      const email = match[0].toLowerCase();
      if (ASSET_EMAIL_RE.test(email)) continue;
      const domain = email.slice(email.lastIndexOf("@") + 1);
      if (PLACEHOLDER_DOMAINS.has(domain)) continue;
      if (emailSeen.has(email)) continue;
      emailSeen.add(email);
      emails.push(email);
      if (emails.length >= MAX_EMAILS) break;
    }
    for (const link of input.links) {
      if (emails.length >= MAX_EMAILS) break;
      if (!link.toLowerCase().startsWith("mailto:")) continue;
      const address = link.slice("mailto:".length).split("?")[0].trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) continue;
      if (ASSET_EMAIL_RE.test(address)) continue;
      const domain = address.slice(address.lastIndexOf("@") + 1);
      if (PLACEHOLDER_DOMAINS.has(domain)) continue;
      if (emailSeen.has(address)) continue;
      emailSeen.add(address);
      emails.push(address);
    }

    // --- Phones (§7.2): libphonenumber-js/max findPhoneNumbersInText.
    const phones: string[] = [];
    const phoneSeen = new Set<string>();
    try {
      for (const found of findPhoneNumbersInText(source)) {
        const formatted = found.number.formatInternational();
        if (phoneSeen.has(formatted)) continue;
        phoneSeen.add(formatted);
        phones.push(formatted);
        if (phones.length >= MAX_PHONES) break;
      }
    } catch {
      // libphonenumber never throws on typical input, but stay safe.
    }

    // --- Links (§7.2): http/https only, classified, capped.
    const socialLinks: string[] = [];
    const contactLinks: string[] = [];
    const otherLinks: string[] = [];
    for (const rawLink of input.links) {
      if (socialLinks.length >= MAX_LINKS && contactLinks.length >= MAX_LINKS && otherLinks.length >= MAX_LINKS) {
        break;
      }
      let link = rawLink.trim();
      if (link.toLowerCase().startsWith("mailto:")) {
        continue;
      }
      if (!/^https?:\/\//i.test(link)) {
        continue;
      }
      link = link.replace(/[.,;)]+$/, "");
      if (isSocialLink(link) && socialLinks.length < MAX_LINKS) {
        socialLinks.push(link);
        continue;
      }
      if (isContactLink(link) && contactLinks.length < MAX_LINKS) {
        contactLinks.push(link);
        continue;
      }
      if (otherLinks.length < MAX_LINKS) {
        otherLinks.push(link);
      }
    }

    // --- Headings (§7.2): first 3 ATX h1-h3, normalized + capped.
    const headings: string[] = [];
    for (const line of source.split(/\r?\n/)) {
      if (headings.length >= MAX_HEADINGS) break;
      const match = /^(#{1,3})\s+(.+)$/.exec(line.trim());
      if (!match) continue;
      const text = normalizeUntrustedText(match[2]).text.trim().slice(0, MAX_HEADING_CHARS);
      if (text.length === 0) continue;
      headings.push(text);
    }

    const title = input.title
      ? normalizeUntrustedText(input.title).text.trim().slice(0, MAX_TITLE_CHARS) || undefined
      : undefined;

    // --- Description (U11 page-header parity): first substantive intro
    // paragraph, bounded. Skips headings, images, link-only lines, lists,
    // blockquotes and table rows so nav boilerplate is not presented as
    // the page description.
    let description: string | undefined;
    for (const rawParagraph of source.split(/\n\s*\n/)) {
      const paragraph = rawParagraph
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .join(" ");
      if (paragraph.length < MIN_DESCRIPTION_CHARS) continue;
      if (/^(#{1,6}\s|!\[|\[|[-*+]\s|>\s|\||```|---|\d+\.\s)/.test(paragraph)) {
        continue;
      }
      const normalized = normalizeUntrustedText(paragraph).text
        .trim()
        .slice(0, MAX_DESCRIPTION_CHARS);
      if (normalized.length >= MIN_DESCRIPTION_CHARS) {
        description = normalized;
        break;
      }
    }

    return {
      emails: unique(emails),
      phones: unique(phones),
      socialLinks: unique(socialLinks),
      contactLinks: unique(contactLinks),
      otherLinks: unique(otherLinks),
      headings,
      title,
      ...(description ? { description } : {}),
    };
  }
}

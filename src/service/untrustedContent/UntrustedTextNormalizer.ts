/**
 * Text hygiene for untrusted third-party content (technical design §5.2).
 * Strips invisible/control Unicode that enables ASCII smuggling or visual
 * spoofing, and neutralizes model role markers and fake tool delimiters
 * without deleting evidence.
 */

/** Soft hyphen, Mongolian vowel separator, zero-width & directional marks,
 *  bidi isolates/overrides, BOM, hangul fillers, and Unicode Tag block. */
const INVISIBLE_UNICODE_RE =
  /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0]|[\u{E0000}-\u{E007F}]/gu;

/** Neutralize model role markers and fake tool delimiters without deleting evidence. */
const ROLE_AND_BOUNDARY_RE =
  /(<\|(?:im_start|im_end|system|user|assistant|endoftext|tool_call|tool_response)\|>|<\/?(?:tool_result|tool_call|system|assistant|untrusted_web_content|untrusted_external_content|document)\b[^>]*>)/gi;

export interface NormalizationResult {
  readonly text: string;
  readonly invisibleCharsRemoved: number;
  readonly boundaryTokensEscaped: number;
}

export function normalizeUntrustedText(raw: string): NormalizationResult {
  const nfkc = raw.normalize("NFKC");
  let invisibleCharsRemoved = 0;
  const withoutInvisible = nfkc.replace(INVISIBLE_UNICODE_RE, () => {
    invisibleCharsRemoved += 1;
    return "";
  });
  let boundaryTokensEscaped = 0;
  const escaped = withoutInvisible.replace(ROLE_AND_BOUNDARY_RE, (match) => {
    boundaryTokensEscaped += 1;
    return match.replace(/</g, "\u2039").replace(/>/g, "\u203A");
  });
  return { text: escaped, invisibleCharsRemoved, boundaryTokensEscaped };
}

import "reflect-metadata";
import * as crypto from "node:crypto";
import { z } from "zod/v4";
import { TOOL_RESULT_POLICY_VERSION } from "@/config/toolResultConfig";
import type {
  ToolResultCursorDecodeResult,
  ToolResultCursorMode,
} from "@/entityTypes/toolResultTypes";

/**
 * Versioned, AUTHENTICATED opaque cursor codec (technical design §8.4).
 *
 * A cursor is NOT an authorization credential. It is an integrity-checked
 * continuation token: it lets a reader resume exactly where it stopped across
 * page boundaries, restart, and the next turn, but every use is still
 * authorized against the live owner/grant/epoch in `ToolResultModule`. Cursor
 * integrity SUPPLEMENTS authorization; it never replaces it.
 *
 * Format v2 (default):
 *   - read:   `c2r.<revision>.<position>.<mac16>` (~30-36 chars)
 *   - search: `c2s.<revision>.<position>.<lastMatchEnd|-><queryDigest|-><mac16>` (~56-64 chars)
 *
 * Why v2 replaced v1 base64url-JSON (`eyJ2Ijox...`, 226-285 chars):
 * Production telemetry showed LLMs corrupted the middle of 226+ char
 * base64url-JSON cursors ~10% of the time (422 INVALID_OUTPUT_CURSOR errors
 * vs only 10 errors for 36-char output_ids). Keeping `outputId`, `mode`, and
 * `policyVersion` in the HMAC-authenticated context rather than repeating them
 * inside base64-JSON shrinks read cursors ~7x (shorter than `output_id`) and
 * removes base64-JSON patterns models try to reconstruct.
 *
 * Legacy v1 cursors (`<base64url-json>.<mac32>`) remain accepted on decode so
 * persisted receipts across upgrades keep working.
 */

const V1_CURSOR_VERSION = 1;
const V2_CURSOR_VERSION = 2;
const V2_READ_PREFIX = "c2r";
const V2_SEARCH_PREFIX = "c2s";
const V2_MAC_BYTES = 16;
const MAX_REVISION = 1000;

const v1CursorPayloadSchema = z.object({
  v: z.literal(V1_CURSOR_VERSION),
  outputId: z.string().max(64),
  revision: z.number().int().min(1).max(MAX_REVISION),
  mode: z.enum(["read", "search"]),
  // Bounded: an unbounded offset would let a cursor past EOF return an empty
  // page that still claims the whole output was read.
  position: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  queryDigest: z.string().max(64).optional(),
  lastMatchEnd: z.number().int().min(0).optional(),
  policyVersion: z.string().max(64),
});

/**
 * HMAC key. A caller that does not inject one gets an ephemeral key, which is
 * correct for a single process lifetime and makes rotation explicit: pass a
 * persisted app-managed key to keep cursors valid across restarts.
 */
let activeKey: Buffer = crypto.randomBytes(32);

/** Install a persistent app-managed key so cursors survive a restart. */
export function setToolResultCursorKey(key: Buffer): void {
  if (key.length < 16) {
    throw new Error("tool-result cursor key must be at least 16 bytes");
  }
  activeKey = key;
}

/** Derive a stable key from an app-managed secret. */
export function deriveToolResultCursorKey(secret: string): Buffer {
  return crypto.createHash("sha256").update(secret, "utf8").digest();
}

function signV1(payload: string): string {
  return crypto.createHmac("sha256", activeKey).update(payload).digest("base64url");
}

function signV2(canonical: string): string {
  return crypto
    .createHmac("sha256", activeKey)
    .update(canonical, "utf8")
    .digest()
    .subarray(0, V2_MAC_BYTES)
    .toString("base64url");
}

function buildV2CanonicalInput(input: {
  readonly policyVersion: string;
  readonly outputId: string;
  readonly mode: ToolResultCursorMode;
  readonly revision: number;
  readonly position: number;
  readonly queryDigest?: string;
  readonly lastMatchEnd?: number;
}): string {
  return [
    "c2",
    input.policyVersion,
    input.outputId,
    input.mode,
    String(input.revision),
    String(input.position),
    input.lastMatchEnd !== undefined ? String(input.lastMatchEnd) : "",
    input.queryDigest ?? "",
  ].join("\n");
}

function encodeQueryDigestCompact(queryDigest?: string): string {
  if (!queryDigest) return "-";
  if (/^[0-9a-f]{32}$/i.test(queryDigest)) {
    return Buffer.from(queryDigest, "hex").toString("base64url");
  }
  return `r_${Buffer.from(queryDigest, "utf8").toString("base64url")}`;
}

function decodeQueryDigestCompact(token: string): string | undefined | null {
  if (token === "-") return undefined;
  if (token.startsWith("r_")) {
    const raw = token.slice(2);
    if (!/^[A-Za-z0-9_-]+$/.test(raw)) return null;
    const decoded = Buffer.from(raw, "base64url").toString("utf8");
    return decoded.length <= 64 ? decoded : null;
  }
  if (!/^[A-Za-z0-9_-]{22}$/.test(token)) return null;
  const bytes = Buffer.from(token, "base64url");
  if (bytes.byteLength !== 16) return null;
  return bytes.toString("hex");
}

function parseStrictNonNegativeInt(token: string): number | null {
  if (!/^\d{1,16}$/.test(token)) return null;
  const n = Number(token);
  if (!Number.isSafeInteger(n) || n < 0) return null;
  return n;
}

function timingSafeEqualUtf8(aStr: string, bStr: string): boolean {
  const a = Buffer.from(aStr, "utf8");
  const b = Buffer.from(bStr, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Digest a literal search query so a cursor is bound to the query it resumed. */
export function digestSearchQuery(query: string): string {
  return crypto.createHash("sha256").update(query, "utf8").digest("hex").slice(0, 32);
}

/** Build a signed cursor for a read or search continuation. */
export function encodeToolResultCursor(input: {
  readonly outputId: string;
  readonly revision: number;
  readonly mode: ToolResultCursorMode;
  readonly position: number;
  readonly queryDigest?: string;
  readonly lastMatchEnd?: number;
}): string {
  const canonical = buildV2CanonicalInput({
    policyVersion: TOOL_RESULT_POLICY_VERSION,
    outputId: input.outputId,
    mode: input.mode,
    revision: input.revision,
    position: input.position,
    queryDigest: input.queryDigest,
    lastMatchEnd: input.lastMatchEnd,
  });
  const mac = signV2(canonical);
  if (input.mode === "read") {
    return `${V2_READ_PREFIX}.${input.revision}.${input.position}.${mac}`;
  }
  const lastMatchToken =
    input.lastMatchEnd !== undefined ? String(input.lastMatchEnd) : "-";
  const queryToken = encodeQueryDigestCompact(input.queryDigest);
  return `${V2_SEARCH_PREFIX}.${input.revision}.${input.position}.${lastMatchToken}.${queryToken}.${mac}`;
}

interface ParsedV2Parts {
  readonly mode: ToolResultCursorMode;
  readonly revision: number;
  readonly position: number;
  readonly lastMatchEnd?: number;
  readonly queryDigest?: string;
  readonly mac: string;
}

function parseV2ReadParts(parts: readonly string[]): ParsedV2Parts | null {
  if (parts.length !== 4) return null;
  const revision = parseStrictNonNegativeInt(parts[1]);
  const position = parseStrictNonNegativeInt(parts[2]);
  if (revision === null || position === null || parts[3].length === 0) {
    return null;
  }
  return { mode: "read", revision, position, mac: parts[3] };
}

function parseV2SearchParts(parts: readonly string[]): ParsedV2Parts | null {
  if (parts.length !== 6) return null;
  const revision = parseStrictNonNegativeInt(parts[1]);
  const position = parseStrictNonNegativeInt(parts[2]);
  if (revision === null || position === null || parts[5].length === 0) {
    return null;
  }
  const lastMatchEnd =
    parts[3] === "-" ? undefined : parseStrictNonNegativeInt(parts[3]);
  if (parts[3] !== "-" && lastMatchEnd === null) return null;
  const queryDigest = decodeQueryDigestCompact(parts[4]);
  if (queryDigest === null) return null;
  return {
    mode: "search",
    revision,
    position,
    ...(lastMatchEnd !== null && lastMatchEnd !== undefined
      ? { lastMatchEnd }
      : {}),
    ...(queryDigest !== undefined ? { queryDigest } : {}),
    mac: parts[5],
  };
}

function decodeV2Cursor(
  candidate: string,
  expected: {
    readonly outputId: string;
    readonly mode: ToolResultCursorMode;
    readonly revision?: number;
    readonly queryDigest?: string;
  }
): ToolResultCursorDecodeResult {
  const parts = candidate.split(".");
  const parsed =
    parts[0] === V2_READ_PREFIX
      ? parseV2ReadParts(parts)
      : parts[0] === V2_SEARCH_PREFIX
        ? parseV2SearchParts(parts)
        : null;
  if (!parsed || parsed.revision < 1 || parsed.revision > MAX_REVISION) {
    return { ok: false, code: "INVALID_OUTPUT_CURSOR" };
  }
  if (parsed.mode !== expected.mode) {
    return { ok: false, code: "INVALID_OUTPUT_CURSOR" };
  }

  const expectedMac = signV2(
    buildV2CanonicalInput({
      policyVersion: TOOL_RESULT_POLICY_VERSION,
      outputId: expected.outputId,
      mode: parsed.mode,
      revision: parsed.revision,
      position: parsed.position,
      queryDigest: parsed.queryDigest,
      lastMatchEnd: parsed.lastMatchEnd,
    })
  );
  if (!timingSafeEqualUtf8(parsed.mac, expectedMac)) {
    return { ok: false, code: "INVALID_OUTPUT_CURSOR" };
  }
  if (expected.revision !== undefined && parsed.revision !== expected.revision) {
    return { ok: false, code: "INVALID_OUTPUT_CURSOR" };
  }
  if (
    expected.queryDigest !== undefined &&
    parsed.queryDigest !== expected.queryDigest
  ) {
    return { ok: false, code: "INVALID_OUTPUT_CURSOR" };
  }

  return {
    ok: true,
    payload: {
      v: V2_CURSOR_VERSION,
      outputId: expected.outputId,
      revision: parsed.revision,
      mode: parsed.mode,
      position: parsed.position,
      ...(parsed.queryDigest !== undefined ? { queryDigest: parsed.queryDigest } : {}),
      ...(parsed.lastMatchEnd !== undefined ? { lastMatchEnd: parsed.lastMatchEnd } : {}),
      policyVersion: TOOL_RESULT_POLICY_VERSION,
    },
  };
}

function decodeV1Cursor(
  candidate: string,
  expected: {
    readonly outputId: string;
    readonly mode: ToolResultCursorMode;
    readonly revision?: number;
    readonly queryDigest?: string;
  }
): ToolResultCursorDecodeResult {
  const dot = candidate.lastIndexOf(".");
  if (dot <= 0) return { ok: false, code: "INVALID_OUTPUT_CURSOR" };
  const body = candidate.slice(0, dot);
  const signature = candidate.slice(dot + 1);

  // Constant-time comparison; a timing oracle here would leak the MAC.
  const expectedSignature = signV1(body);
  if (!timingSafeEqualUtf8(signature, expectedSignature)) {
    return { ok: false, code: "INVALID_OUTPUT_CURSOR" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return { ok: false, code: "INVALID_OUTPUT_CURSOR" };
  }
  const result = v1CursorPayloadSchema.safeParse(parsed);
  if (!result.success) return { ok: false, code: "INVALID_OUTPUT_CURSOR" };
  const payload = result.data;

  // The schema only proves policyVersion is PRESENT; comparing it to the
  // current policy is what actually invalidates cursors minted under an older
  // policy after a rotation. Without this the version field was decoration.
  if (payload.policyVersion !== TOOL_RESULT_POLICY_VERSION) {
    return { ok: false, code: "INVALID_OUTPUT_CURSOR" };
  }

  if (payload.outputId !== expected.outputId) {
    return { ok: false, code: "INVALID_OUTPUT_CURSOR" };
  }
  // A search cursor is not a read cursor: using one as the other would let a
  // caller skip content it never examined.
  if (payload.mode !== expected.mode) {
    return { ok: false, code: "INVALID_OUTPUT_CURSOR" };
  }
  if (expected.revision !== undefined && payload.revision !== expected.revision) {
    return { ok: false, code: "INVALID_OUTPUT_CURSOR" };
  }
  if (
    expected.queryDigest !== undefined &&
    payload.queryDigest !== expected.queryDigest
  ) {
    return { ok: false, code: "INVALID_OUTPUT_CURSOR" };
  }
  return { ok: true, payload };
}

/**
 * Decode and authenticate a cursor.
 *
 * Validation is strict and happens BEFORE any content read: signature, schema,
 * numeric ranges, version, and the caller's expected output/mode. A rejected
 * cursor leaves the caller free to restart from the beginning using a valid
 * output id, which is always permitted.
 *
 * Whitespace around the token is trimmed before authentication: the cursor is
 * an opaque string the MODEL transcribes between turns, and copy artifacts
 * (a wrapping newline, a leading space from quoting) are not part of the
 * signature. Trimming recovers an otherwise-valid cursor that a bare HMAC
 * comparison would reject (2026-10-21 incident: a cursor minted moments
 * earlier by the same process failed with INVALID_OUTPUT_CURSOR).
 */
export function decodeToolResultCursor(
  raw: unknown,
  expected: {
    readonly outputId: string;
    readonly mode: ToolResultCursorMode;
    readonly revision?: number;
    readonly queryDigest?: string;
  }
): ToolResultCursorDecodeResult {
  const candidate = typeof raw === "string" ? raw.trim() : null;
  if (candidate === null || candidate.length === 0 || candidate.length > 4096) {
    return { ok: false, code: "INVALID_OUTPUT_CURSOR" };
  }
  if (
    candidate.startsWith(`${V2_READ_PREFIX}.`) ||
    candidate.startsWith(`${V2_SEARCH_PREFIX}.`)
  ) {
    return decodeV2Cursor(candidate, expected);
  }
  return decodeV1Cursor(candidate, expected);
}

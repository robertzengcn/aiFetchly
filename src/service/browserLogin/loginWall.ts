/**
 * A page is a login wall only when it is actually asking for credentials.
 * A signed-in page that still has a hidden password field in the DOM, or a
 * URL that merely contains "auth" or "session" as a substring, is not one.
 */

const LOGIN_PATH_SEGMENT =
  /^(?:login|log-in|log_in|signin|sign-in|sign_in|signup|sign-up|sign_up|register|auth|session|sso)$/i;

const GOOGLE_ACCOUNT_HOST = /(?:^|\.)accounts\.google\.com$/i;

export interface LoginWallSignals {
  readonly url?: string | null;
  readonly notices?: ReadonlyArray<{ readonly code: string }> | null;
  readonly passwordFieldVisible?: boolean;
}

function pathSegments(path: string): string[] {
  return path
    .split("/")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
}

/** Dedicated sign-in, registration, or SSO path. Substrings such as "author" do not match. */
export function urlIsLoginWall(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }
  const segments = pathSegments(parsed.pathname);
  if (segments.some((segment) => LOGIN_PATH_SEGMENT.test(segment))) {
    return true;
  }
  const hashPath = parsed.hash.replace(/^#!?/, "");
  if (pathSegments(hashPath).some((segment) => LOGIN_PATH_SEGMENT.test(segment))) {
    return true;
  }
  if (
    GOOGLE_ACCOUNT_HOST.test(parsed.hostname) &&
    /signin|login|challenge|identifier/i.test(`${parsed.pathname}${parsed.hash}`)
  ) {
    return true;
  }
  return false;
}

function noticeCodes(raw: unknown): Array<{ readonly code: string }> {
  if (!Array.isArray(raw)) {
    return [];
  }
  const codes: Array<{ readonly code: string }> = [];
  for (const notice of raw) {
    if (typeof notice !== "object" || notice === null || !("code" in notice)) {
      continue;
    }
    const code = notice.code;
    if (typeof code === "string") {
      codes.push({ code });
    }
  }
  return codes;
}

/** Login-wall check for a model-facing observation record (`url` and `notices` are untrusted). */
export function recordIsLoginWall(record: Record<string, unknown> | null): boolean {
  if (record === null) {
    return false;
  }
  const url = typeof record.url === "string" ? record.url : null;
  return pageIsLoginWall({ url, notices: noticeCodes(record.notices) });
}

/**
 * True when the live page is a sign-in or registration form.
 * An on-screen password field counts. A hidden field does not: callers
 * must only set `passwordFieldVisible` or `sensitive_field_visible` for
 * a field the user can see.
 */
export function pageIsLoginWall(signals: LoginWallSignals): boolean {
  if (signals.passwordFieldVisible === true) {
    return true;
  }
  if (signals.notices?.some((notice) => notice.code === "sensitive_field_visible") === true) {
    return true;
  }
  if (typeof signals.url === "string" && signals.url.length > 0 && urlIsLoginWall(signals.url)) {
    return true;
  }
  return false;
}

export const ALREADY_SIGNED_IN_GUIDANCE =
  "No sign-in form is visible. Continue if already signed in. If authentication is required, open the sign-in form and use browser_sign_in before requesting help.";

/** Recoverable sign-in failures do not authorize a manual takeover. */
export function signInRecoveryGuidance(reason: string | undefined): string | undefined {
  switch (reason) {
    case "form_not_found":
      return "Open the correct sign-in method before trying again. For an email-only flow, follow the visible steps with authorized details.";
    case "observation_unavailable":
      return "Observe the page again before attempting sign-in. Authentication is unknown.";
    case "verification_unconfirmed":
      return "Vision could not confirm a challenge. Observe again. Do not ask the user to solve a verification or bypass it.";
    case "login_outcome_unconfirmed":
      return "Observe the page before taking another action. Do not resubmit credentials.";
    default:
      return undefined;
  }
}

/**
 * Privileged login-form filler (PRD §6.8 / A-FR-16..21; technical design §14).
 *
 * Runs in the browser worker. The password arrives inside a single
 * FILL_LOGIN_FORM request and is wiped after use; results carry outcome +
 * field stamps, never values.
 *
 * The page scripts below are REAL FUNCTIONS (not string-encoded function
 * expressions): Puppeteer serializes a passed function and invokes it with
 * the serializable argument, so the body always executes (T02).
 *
 * Layer A (hard rules, evaluated in-page immediately before input):
 *   - the page is HTTPS;
 *   - EVERY frame that receives a value — including the top frame — is on
 *     one of the site's allowed domains;
 *   - the password target is an HTMLInputElement with type === "password",
 *     enabled, visible, and hit-testable;
 *   - in login mode exactly ONE visible password input exists in the form.
 *
 * Layer B (verify the input landed where intended — T03/T04):
 *   - the password target is REVALIDATED (type, enabled/readonly, visible,
 *     hit-test, same-form identity) AFTER the username set, because page
 *     input/change handlers can mutate or replace it synchronously;
 *   - values set via the native value setter + input/change events; read
 *     back LENGTH ONLY, per field;
 *   - every OTHER input's length is compared independently (a prefilled
 *     username cannot fail the fill, and equal-and-opposite changes cannot
 *     evade detection); any unexpected change clears EVERY affected field;
 *   - readback mismatch clears the touched fields before aborting;
 *   - submit through the password field's own form (requestSubmit with
 *     focus checks) — never a control outside the form.
 */

export interface LoginFillTarget {
  readonly mode: "login" | "register";
  readonly allowedDomainSuffixes: readonly string[];
  readonly recipeStep: {
    readonly usernameField: string | null;
    readonly passwordField: string | null;
    readonly submitVia: "form" | "enter";
  } | null;
  /** T21: top-level recipe fingerprints (used by the page function). */
  readonly usernameField?: string | null;
  readonly passwordField?: string | null;
  readonly username: string;
  readonly password: string;
  /**
   * R-REG-01: the email the credential card collected. When present AND
   * the form has a DISTINCT email input, it is typed into that field —
   * the username value alone must never land in an email-only field
   * (autocomplete="email" otherwise wins over a bare Username field and
   * corrupts the email, which the site then rejects).
   */
  readonly email?: string;
  /**
   * F10: invoked before EVERY round — a user takeover mid-fill must
   * stop further credential rounds from running.
   */
  readonly shouldAbort?: () => boolean;
  /**
   * When true, the caller visually confirmed via screenshot that no visible
   * verification widget is blocking the form (e.g. invisible Turnstile/reCAPTCHA v3).
   */
  readonly skipSiteVerificationCheck?: boolean;
}

export type LoginFillOutcome =
  | "success"
  | "wrong_credential"
  | "challenge"
  | "unknown";

export interface LoginFillResult {
  readonly outcome: LoginFillOutcome;
  readonly reasonCode: string | null;
  readonly filledFieldStamps: readonly string[];
  /** T21: learned-recipe payload (form action + field fingerprints). */
  readonly recipe?: {
    formAction: string | null;
    usernameField: string;
    passwordField: string;
  };
}

export interface LoginFillPageLike {
  url(): string;
  evaluate<T>(script: unknown, ...args: unknown[]): Promise<T>;
}

/**
 * The fill body. Passed to page.evaluate as a FUNCTION with one
 * serializable payload — never as a bare string expression (T02).
 */
export function fillLoginPageFunction(input: {
  mode: "login" | "register";
  allowedDomainSuffixes: string[];
  username: string;
  password: string;
  /** R-REG-01: optional companion email (see LoginFillTarget.email). */
  email?: string | null;
  submitVia: "form" | "enter";
  /** T21: saved recipe field fingerprints (name/id/autocomplete). */
  usernameField?: string | null;
  passwordField?: string | null;
  /** T21: the username round already submitted (two-step login step 2). */
  usernameFilled?: boolean;
  /** Read the site's verification state before any credentials are sent. */
  probeSiteVerification?: boolean;
  /** Allow submission without blocking on DOM CAPTCHA markers after visual confirmation. */
  skipSiteVerificationCheck?: boolean;
}): LoginFillPageResult {
  // B08: realm-safe type checks — a same-origin iframe's elements come
  // from a DIFFERENT DOM realm; `el instanceof topWindow.Element` fails
  // for them. Every check consults the element's own realm.
  const isElementOfOwnRealm = (el: unknown): el is Element => {
    if (!(el instanceof Element)) return false;
    const frameElement = el as Element & {
      ownerDocument?: { defaultView?: unknown };
    };
    const realmElement = (frameElement.ownerDocument?.defaultView as
      | { Element?: unknown }
      | undefined)?.Element;
    return (
      realmElement === undefined ||
      el instanceof (realmElement as typeof Element)
    );
  };
  const isNodeOfOwnRealm = (el: unknown): el is Node => {
    if (!(el instanceof Node)) return false;
    const frameNode = el as Node & { ownerDocument?: { defaultView?: unknown } };
    const realmNode = (frameNode.ownerDocument?.defaultView as
      | { Node?: unknown }
      | undefined)?.Node;
    return realmNode === undefined || el instanceof (realmNode as typeof Node);
  };
  const isHtmlInputOfOwnRealm = (el: unknown): el is HTMLInputElement => {
    if (!(el instanceof HTMLInputElement)) return false;
    const frameEl = el as HTMLInputElement & {
      ownerDocument?: { defaultView?: unknown };
    };
    const realmInput = (frameEl.ownerDocument?.defaultView as
      | { HTMLInputElement?: unknown }
      | undefined)?.HTMLInputElement;
    return (
      realmInput === undefined ||
      el instanceof (realmInput as typeof HTMLInputElement)
    );
  };
  const isVisible = (el: Element): boolean => {
    if (!isElementOfOwnRealm(el)) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    // A-FR-16: visibility is judged by the element's OWN frame window —
    // a same-origin iframe's form is laid out in that frame's viewport.
    const win =
      (el.ownerDocument?.defaultView as Window | null | undefined) ?? window;
    const style = win.getComputedStyle(el);
    return style.visibility !== "hidden" && style.display !== "none";
  };
  const hitTestable = (el: Element): boolean => {
    // A-FR-16: hit-testing runs against the element's OWN document —
    // frame-local coordinates resolve within the frame, not the top page.
    const doc = el.ownerDocument ?? document;
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const top = doc.elementFromPoint(cx, cy);
    return top === el || (isNodeOfOwnRealm(top) && el.contains(top));
  };
  const hostAllowed = (): boolean =>
    input.allowedDomainSuffixes.some(
      (suffix) =>
        location.hostname === suffix ||
        location.hostname.endsWith("." + suffix)
    );
  // A-FR-16: a same-site frame check — the frame must ALSO be on an
  // allowed domain (never a cross-origin or off-domain frame).
  const frameAllowed = (frame: HTMLIFrameElement): boolean => {
    try {
      const frameDoc = frame.contentDocument;
      if (!frameDoc) return false; // cross-origin: inaccessible, skip
      const frameHost = frameDoc.location?.hostname ?? "";
      return input.allowedDomainSuffixes.some(
        (suffix) =>
          frameHost === suffix || frameHost.endsWith("." + suffix)
      );
    } catch {
      return false;
    }
  };
  const passwordSafe = (pw: HTMLInputElement): boolean =>
    isHtmlInputOfOwnRealm(pw) &&
    pw.type === "password" &&
    !pw.disabled &&
    !pw.readOnly &&
    isVisible(pw) &&
    hitTestable(pw);

  const pageFailure = (): string | null => {
    if (location.protocol !== "https:") return "insecure_page";
    return hostAllowed() ? null : "origin_mismatch";
  };
  // Layer A also applies to the top frame.
  const failure = pageFailure();
  if (failure !== null) {
    return { ok: false, reasonCode: failure };
  }

  // F09: STABLE field identity for stamps and saved recipes — the
  // per-observation data-mb-obs ordinal is not reusable across
  // observations and must never become a recipe fingerprint.
  const stampOf = (el: HTMLInputElement): string =>
    el.name || el.id || (el.getAttribute("autocomplete") ?? "") || "unnamed";
  const setNativeValue = (el: HTMLInputElement, value: string): void => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set;
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  // A-FR-19: the KEYSTROKE fallback — some frameworks ignore programmatic
  // value sets (no per-char input events, or a masked state binding).
  // Focus is VERIFIED first (the secret must never be typed into a
  // different field), then the value is entered via per-character
  // insertText events and read back. Returns false when the focus check
  // fails or the readback does not match — the caller clears and aborts.
  const setViaKeystrokes = (
    el: HTMLInputElement,
    value: string
  ): boolean => {
    // A-FR-16: focus/execCommand run against the element's OWN document
    // so same-site frame fields work identically.
    const doc = el.ownerDocument ?? document;
    el.focus();
    if (doc.activeElement !== el) {
      return false;
    }
    // Focus checks after each char would be per-char; the bounded version
    // verifies focus, clears, enters via execCommand (real input events
    // fire), and re-verifies the final value + that focus never moved.
    // B08: setSelectionRange exists on text-like inputs only — email/tel
    // inputs may throw in Chromium; typeof guard before the call.
    const selection = (
      el as unknown as { setSelectionRange?: (s: number, e: number) => void }
    ).setSelectionRange;
    if (typeof selection === "function") {
      try {
        selection.call(el, el.value.length, el.value.length);
      } catch {
        // Cursor placement is best-effort — typing proceeds without it.
      }
    }
    // Guard: environments without execCommand (or engines that refuse
    // insertText) fail the fallback honestly — the caller clears/aborts.
    if (typeof doc.execCommand !== "function") {
      return false;
    }
    const okInsert = doc.execCommand("insertText", false, value);
    if (!okInsert) {
      return false;
    }
    if (doc.activeElement !== el) {
      return false;
    }
    return el.value === value;
  };
  // A-FR-19: set-with-fallback — native setter first; when the readback
  // disagrees, ONE bounded keystroke attempt; a mismatch either way is
  // the caller's abort condition.
  const setValueWithFallback = (
    el: HTMLInputElement,
    value: string
  ): boolean => {
    setNativeValue(el, value);
    if (el.value === value) {
      return true;
    }
    setNativeValue(el, "");
    return setViaKeystrokes(el, value);
  };
  const stamps: string[] = [];

  // A-FR-16: forms come from the TOP document AND from SAME-SITE
  // same-origin iframes on allowed domains (the login form may live in a
  // frame). Cross-origin/off-domain frames are inaccessible and skipped.
  const docs: Document[] = [document];
  for (const frame of Array.from(document.querySelectorAll("iframe"))) {
    if (frameAllowed(frame) && frame.contentDocument) {
      docs.push(frame.contentDocument);
    }
  }
  const forms: HTMLFormElement[] = docs.flatMap((doc) =>
    Array.from(doc.querySelectorAll("form"))
  );
  const hasPendingSiteVerification = (form: HTMLFormElement): boolean => {
    const widget = input.skipSiteVerificationCheck
      ? null
      : form.querySelector(
          '.cf-turnstile, [class*="turnstile" i], .g-recaptcha, [class*="recaptcha" i], .h-captcha, [class*="hcaptcha" i], iframe[src*="recaptcha"], iframe[src*="turnstile"], iframe[src*="hcaptcha"]'
        );
    if (!widget) return false;
    const response = form.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      'input[name="cf-turnstile-response"], textarea[name="g-recaptcha-response"], input[name="g-recaptcha-response"], input[name="h-captcha-response"], textarea[name="h-captcha-response"]'
    );
    return !response?.value;
  };
  const probeSiteVerification = (): LoginFillPageResult => {
    const pending = forms.some((form): boolean => {
      const passwords = Array.from(form.querySelectorAll('input[type="password"]'));
      return passwords.some(isVisible) && hasPendingSiteVerification(form);
    });
    return { ok: false, reasonCode: pending ? "captcha_in_form" : null };
  };
  if (input.probeSiteVerification) return probeSiteVerification();
  // A-FR-16: the tamper snapshot covers EVERY scanned document — a frame
  // input is as much a potential recipient as a top-page one.
  const snapshotInputs = (): HTMLInputElement[] =>
    docs.flatMap((doc) => Array.from(doc.querySelectorAll("input")));
  const candidates: Array<{
    form: HTMLFormElement;
    passwordInput: HTMLInputElement;
    usernameInput: HTMLInputElement;
    /** R-REG-01: the distinct email input reserved for the email value. */
    emailInput: HTMLInputElement | null;
    passwordOnly?: boolean;
  }> = [];
  const matchByFingerprint = (
    el: HTMLInputElement,
    fingerprint: string | null | undefined
  ): boolean => {
    if (!fingerprint) return false;
    const f = fingerprint.toLowerCase();
    return (
      el.name.toLowerCase() === f ||
      el.id.toLowerCase() === f ||
      (el.getAttribute("autocomplete") ?? "").toLowerCase() === f
    );
  };
  const autocompleteIs = (
    el: HTMLInputElement,
    ...values: string[]
  ): boolean => {
    const a = (el.getAttribute("autocomplete") ?? "").toLowerCase();
    return values.includes(a);
  };
  // R-REG-01: SEMANTIC username/email detection. Autocomplete attributes
  // alone mis-rank fields: a bare Username input (no autocomplete) loses
  // to a later Email input (autocomplete="email"), so the USERNAME value
  // is typed into the EMAIL field and the site rejects the form. Names,
  // ids, and aria-labels carry the field's intent just as strongly.
  // CAREFUL: a bare `user_name`/`user[name]` is the PROFILE-NAME field in
  // common Rails/Django schemes — the marker must be "username" (or a
  // handle), never a bare "name".
  const fieldTextIs = (el: HTMLInputElement, re: RegExp): boolean =>
    re.test(el.name ?? "") ||
    re.test(el.id ?? "") ||
    re.test(el.getAttribute("aria-label") ?? "");
  const isUsernameField = (el: HTMLInputElement): boolean =>
    autocompleteIs(el, "username") ||
    fieldTextIs(el, /username|user[_-]?handle|\bhandle\b|screen[_-]?name/i);
  const isEmailField = (el: HTMLInputElement): boolean =>
    (el.getAttribute("type") ?? "").toLowerCase() === "email" ||
    autocompleteIs(el, "email") ||
    fieldTextIs(el, /e-?mail/i);
  const identifierFor = (el: HTMLInputElement | null): string =>
    el && isEmailField(el) ? input.email?.trim() || input.username : input.username;
  const selectPasswordInput = (
    passwordInputs: HTMLInputElement[]
  ): HTMLInputElement => {
    const fingerprinted = passwordInputs.find((el) =>
      matchByFingerprint(el, input.passwordField)
    );
    if (fingerprinted) return fingerprinted;
    if (input.mode === "register") {
      const created = passwordInputs.find((el) =>
        autocompleteIs(el, "new-password")
      );
      if (created) return created;
    }
    return passwordInputs[0]!;
  };
  // T21/F09: the TWO-STEP step-1 branch — a visible username input with
  // NO password input is filled + submitted so the orchestrator can run
  // the password round on the page that follows. The SAME deterministic
  // selection as the password-bearing branch (recipe fingerprint first,
  // then autocomplete evidence): an earlier unrelated search form must
  // never receive the credential, and equally eligible forms are
  // refused. Returns null when no username-only form exists.
  const fillUsernameOnlyForm = (): LoginFillPageResult | null => {
    const usernameOnly: Array<{
      form: HTMLFormElement;
      usernameInput: HTMLInputElement;
    }> = [];
    for (const form of forms) {
      const hasPassword =
        Array.from(form.querySelectorAll('input[type="password"]')).filter(
          (el) => isVisible(el)
        ).length > 0;
      if (hasPassword) continue;
      const eligible = Array.from(
        form.querySelectorAll<HTMLInputElement>(
          'input[type="email"], input[type="text"], input[type="tel"]'
        )
      ).filter(
        (el) => isVisible(el) && !el.disabled && !el.readOnly
      );
      const usernameInput =
        eligible.find((el) => matchByFingerprint(el, input.usernameField)) ??
        eligible.find((el) => autocompleteIs(el, "username", "email")) ??
        eligible[0];
      if (!usernameInput) continue;
      usernameOnly.push({ form, usernameInput });
    }
    if (usernameOnly.length > 1) {
      const scoreOnly = (c: (typeof usernameOnly)[number]): number =>
        (matchByFingerprint(c.usernameInput, input.usernameField) ? 4 : 0) +
        (autocompleteIs(c.usernameInput, "username", "email") ? 2 : 0);
      const best = Math.max(...usernameOnly.map(scoreOnly));
      const tied = usernameOnly.filter((c) => scoreOnly(c) === best);
      if (tied.length > 1) {
        return { ok: false, reasonCode: "ambiguous_login_form" };
      }
      usernameOnly.length = 0;
      usernameOnly.push(tied[0]!);
    }
    const only = usernameOnly[0];
    if (!only) {
      return null;
    }
    // F09: a form already submitted in THIS document means the page
    // never transitioned — never resubmit the same username form.
    if (only.form.getAttribute("data-mb-submitted") === "1") {
      return { ok: false, reasonCode: "two_step_no_transition" };
    }
    only.form.setAttribute("data-mb-submitted", "1");
    // B08: the username-only branch uses the SAME verified fill — native
    // setter, then the focus-verified keystroke fallback; a mismatch
    // CLEARS the field and refuses (never submits a partially filled
    // username forward).
    if (!setValueWithFallback(only.usernameInput, identifierFor(only.usernameInput))) {
      setNativeValue(only.usernameInput, "");
      return {
        ok: false,
        reasonCode: "fill_readback_mismatch",
        stamps: [stampOf(only.usernameInput)],
      };
    }
    only.form.requestSubmit();
    return {
      ok: true,
      reasonCode: null,
      stamps: [stampOf(only.usernameInput)],
      usernameOnlySubmitted: true,
      formAction: only.form.getAttribute("action"),
    };
  };
  let registrationFormSeen = false;
  for (const form of forms) {
    const passwordInputs = Array.from(
      form.querySelectorAll<HTMLInputElement>('input[type="password"]')
    ).filter((el) => isVisible(el));
    if (passwordInputs.length === 0) continue;
    if (input.mode === "login" && passwordInputs.length !== 1) {
      return { ok: false, reasonCode: "ambiguous_password_field" };
    }
    // A-FR-20: autocomplete="new-password" marks a REGISTRATION form. In
    // login mode the automated credential must never land in it — filling
    // could CREATE an account. The form is skipped; when every candidate
    // is a registration form the fill refuses outright.
    if (
      input.mode === "login" &&
      autocompleteIs(passwordInputs[0]!, "new-password")
    ) {
      registrationFormSeen = true;
      continue;
    }
    // T21: saved recipe first, deterministic detection second.
    const eligibleUsernames = Array.from(
      form.querySelectorAll<HTMLInputElement>(
        'input[type="email"], input[type="text"], input[type="tel"]'
      )
    ).filter(
      (el) => isVisible(el) && !el.disabled && !el.readOnly
    );
    // R-REG-01: when a companion email was collected, the email input is
    // RESERVED for it — the username must go to a DIFFERENT field.
    const providedEmail = (input.email ?? "").trim();
    const emailTarget =
      providedEmail.length > 0
        ? (eligibleUsernames.find((el) => isEmailField(el)) ?? null)
        : null;
    // F09 + R-REG-01: recipe fingerprint, then the SEMANTIC username
    // field, then autocomplete="username"; the email input is consumed
    // by the email value, so it is only a username FALLBACK when no
    // companion email exists (a username-only login page).
    const usernameInput =
      eligibleUsernames.find((el) =>
        matchByFingerprint(el, input.usernameField)
      ) ??
      eligibleUsernames.find((el) => isUsernameField(el)) ??
      eligibleUsernames.find(
        (el) => autocompleteIs(el, "username") && el !== emailTarget
      ) ??
      (emailTarget === null
        ? (eligibleUsernames.find((el) => autocompleteIs(el, "email")) ?? null)
        : null) ??
      eligibleUsernames.find((el) => el !== emailTarget) ??
      eligibleUsernames[0];
    // T21: two-step login — step 2 (password-only) pages are valid when
    // the username was already submitted in a previous round.
    if (!usernameInput && input.usernameFilled) {
      candidates.push({
        form,
        passwordInput: passwordInputs[0]!,
        usernameInput: null as unknown as HTMLInputElement,
        emailInput: null,
        passwordOnly: true,
      });
      continue;
    }
    if (!usernameInput) continue;
    const passwordInput = selectPasswordInput(passwordInputs);
    candidates.push({
      form,
      passwordInput,
      usernameInput,
      // When the email field is the primary identifier, identifierFor
      // supplies its value. A separate field is filled below.
      emailInput:
        emailTarget !== null && emailTarget !== usernameInput
          ? emailTarget
          : null,
    });
  }
  if (candidates.length === 0) {
    // A-FR-20: every password-bearing form was a registration form —
    // login mode refuses (never create an account implicitly).
    if (registrationFormSeen) {
      return { ok: false, reasonCode: "registration_form_detected" };
    }
    // T21: two-step login step 1 — a visible username input with NO
    // password input: fill + submit, report so the orchestrator can run
    // the password round on the next page (bounded, max 3 pages).
    const usernameOnlyResult = fillUsernameOnlyForm();
    if (usernameOnlyResult !== null) {
      return usernameOnlyResult;
    }
    return { ok: false, reasonCode: "form_not_found" };
  }
  // F09: multiple password-bearing forms never reduce to [0]. Score by
  // recipe and autocomplete evidence; equally eligible forms are
  // refused instead of guessed.
  const scoreCandidate = (c: (typeof candidates)[number]): number => {
    let score = 0;
    if (c.usernameInput) {
      if (matchByFingerprint(c.usernameInput, input.usernameField)) score += 4;
      if (autocompleteIs(c.usernameInput, "username", "email")) score += 2;
    }
    if (matchByFingerprint(c.passwordInput, input.passwordField)) score += 4;
    if (autocompleteIs(c.passwordInput, "current-password")) score += 1;
    if (
      input.mode === "register" &&
      autocompleteIs(c.passwordInput, "new-password")
    ) {
      score += 8;
    }
    return score;
  };
  if (candidates.length > 1) {
    const best = Math.max(...candidates.map(scoreCandidate));
    const tied = candidates.filter((c) => scoreCandidate(c) === best);
    if (tied.length > 1) {
      return { ok: false, reasonCode: "ambiguous_login_form" };
    }
    candidates.length = 0;
    candidates.push(tied[0]!);
  }
  const chosen = candidates[0]!;
  const pw = chosen.passwordInput;
  // R-REG-01: the distinct email field (null when none was reserved).
  const emailField = chosen.emailInput;

  if (!passwordSafe(pw)) {
    return { ok: false, reasonCode: "password_field_unsafe" };
  }

  // T04: per-input length snapshot (NOT a sum) — prefilled usernames and
  // equal-and-opposite foreign changes are both detected.
  const allInputs = snapshotInputs();
  // F09: use element identity (not array indices) so newly inserted
  // inputs after the snapshot are caught by the tamper check.
  const inputSet = new Set(allInputs);
  const lengthsBefore = new Map<Element, number>();
  for (const el of allInputs) {
    lengthsBefore.set(el, el.value.length);
  }
  const clearField = (el: HTMLInputElement): void => {
    setNativeValue(el, "");
  };
  // Register mode also fills confirm-password inputs in the same form.
  const extraPasswordInputs: HTMLInputElement[] = [];
  const passwordPlacementFailure = (): string | null => {
    if (input.mode === "register") {
      const others = Array.from(
        chosen.form.querySelectorAll<HTMLInputElement>('input[type="password"]')
      ).filter(
        (el) =>
          el !== pw &&
          isVisible(el) &&
          !el.disabled &&
          !el.readOnly &&
          el.form === chosen.form
      );
      for (const extra of others) {
        if (!passwordSafe(extra)) return "password_field_unsafe";
        if (!setValueWithFallback(extra, input.password)) {
          extraPasswordInputs.push(extra);
          return "fill_readback_mismatch";
        }
        extraPasswordInputs.push(extra);
        stamps.push(stampOf(extra));
        if (extra.type !== "password") return "password_field_visible";
      }
    }
    if (pw.value.length !== input.password.length) {
      return "fill_readback_mismatch";
    }
    return null;
  };
  const clearTouched = (): void => {
    if (chosen.usernameInput) {
      clearField(chosen.usernameInput);
    }
    if (emailField) {
      clearField(emailField);
    }
    clearField(pw);
    for (const extra of extraPasswordInputs) {
      clearField(extra);
    }
  };

  // --- Username (skipped on a two-step password-only page) -------------------
  const usernameValue = identifierFor(chosen.usernameInput);
  if (!chosen.passwordOnly) {
    // A-FR-19: the native setter first, the VERIFIED keystroke fallback
    // when the framework ignores the programmatic set.
    if (!setValueWithFallback(chosen.usernameInput, usernameValue)) {
      clearTouched();
      return {
        ok: false,
        reasonCode: "fill_readback_mismatch",
        stamps: [stampOf(chosen.usernameInput)],
      };
    }
    stamps.push(stampOf(chosen.usernameInput));
    if (chosen.usernameInput.value.length !== usernameValue.length) {
      clearTouched();
      return { ok: false, reasonCode: "fill_readback_mismatch", stamps };
    }
  }

  // --- R-REG-01: the companion email goes to its OWN field -------------------
  // Typed with the same verified fill (native setter + keystroke fallback).
  const fillEmailField = (): LoginFillPageResult | null => {
    if (!emailField || chosen.passwordOnly) {
      return null;
    }
    const emailValue = (input.email ?? "").trim();
    if (emailValue.length === 0) {
      return null;
    }
    if (!setValueWithFallback(emailField, emailValue)) {
      clearTouched();
      return {
        ok: false,
        reasonCode: "fill_readback_mismatch",
        stamps: [stampOf(emailField)],
      };
    }
    stamps.push(stampOf(emailField));
    if (emailField.value.length !== emailValue.length) {
      clearTouched();
      return { ok: false, reasonCode: "fill_readback_mismatch", stamps };
    }
    return null;
  };
  const emailFailure = fillEmailField();
  if (emailFailure !== null) {
    return emailFailure;
  }

  // --- T03: REVALIDATE the password target AFTER the username set -----------
  const pwAfterUsername = chosen.form.querySelector<HTMLInputElement>(
    'input[type="password"]'
  );
  const sameNode = pwAfterUsername === pw;
  const revalidated = [
    sameNode,
    chosen.passwordInput.type === "password",
    !chosen.passwordInput.disabled,
    !chosen.passwordInput.readOnly,
    isVisible(chosen.passwordInput),
    hitTestable(chosen.passwordInput),
    // Same-form identity via the input's own form association (more
    // reliable across engines than Node.contains).
    chosen.passwordInput.form === chosen.form,
  ];
  if (revalidated.some((check) => !check)) {
    void revalidated;
    // The page handler replaced/toggled the password field — the credential
    // must never land in the mutated target. Clear and abort.
    if (chosen.usernameInput) {
      clearField(chosen.usernameInput);
    }
    if (emailField) {
      clearField(emailField);
    }
    clearField(pw);
    return { ok: false, reasonCode: "password_field_mutated", stamps };
  }
  // Login mode still requires exactly one visible password input.
  if (
    input.mode === "login" &&
    !chosen.passwordOnly &&
    Array.from(
      chosen.form.querySelectorAll('input[type="password"]')
    ).filter((el) => isVisible(el)).length !== 1
  ) {
    clearTouched();
    return { ok: false, reasonCode: "ambiguous_password_field", stamps };
  }

  // --- Password ---------------------------------------------------------------
  // A-FR-19: the native setter first, the VERIFIED keystroke fallback
  // when the framework ignores the programmatic set.
  if (!setValueWithFallback(pw, input.password)) {
    clearTouched();
    return { ok: false, reasonCode: "fill_readback_mismatch", stamps };
  }
  stamps.push(stampOf(pw));

  // A-FR-16/A-AC-04: a show-password toggle may have flipped the field to
  // text DURING the value dispatch — the secret must never rest in a
  // visible field. Re-check and refuse (no submit) when it no longer
  // masks.
  if (pw.type !== "password") {
    setNativeValue(pw, "");
    return { ok: false, reasonCode: "password_field_visible", stamps };
  }
  const placementFailure = passwordPlacementFailure();
  if (placementFailure !== null) {
    clearTouched();
    return { ok: false, reasonCode: placementFailure, stamps };
  }
  // F09: recipient-set equality — an input REMOVED while the credential
  // was being placed means the page mutated the form; submission must
  // not proceed on a set we can no longer account for.
  if (allInputs.some((el) => !el.isConnected)) {
    clearTouched();
    return { ok: false, reasonCode: "recipient_set_changed", stamps };
  }
  // F09: T04 tamper detection — per-input length deltas plus the
  // sentinel scan (LENGTH checks cannot catch a copied secret that
  // replaced an equal-length placeholder). Extracted so the fill body
  // reads as the safety sequence it is.
  const collectLengthChanged = (): HTMLInputElement[] => {
    const tampered: HTMLInputElement[] = [];
    const lengthsAfter = snapshotInputs();
    for (const el of lengthsAfter) {
      const before = lengthsBefore.get(el);
      if (before === undefined) {
        // F09: newly inserted input since the snapshot — a potential
        // recipient injected by a page event handler.
        if (isHtmlInputOfOwnRealm(el) && el.value.length > 0) {
          tampered.push(el);
        }
        continue;
      }
      if (el.value.length === before) continue;
      const isChosenUsername = el === chosen.usernameInput;
      const isChosenPassword = el === pw || extraPasswordInputs.includes(el);
      const isChosenEmail = el === emailField;
      if (isChosenUsername || isChosenPassword || isChosenEmail) continue;
      if (isHtmlInputOfOwnRealm(el)) {
        tampered.push(el);
      }
    }
    return tampered;
  };
  // A-FR-16: the sentinel scan covers every scanned document (frames
  // too). Any OTHER field holding the exact password value is a leaked
  // recipient — a copy LENGTH checks cannot detect.
  const collectSentinelRecipients = (): HTMLInputElement[] => {
    const recipients: HTMLInputElement[] = [];
    for (const el of docs.flatMap((doc) =>
      Array.from(doc.querySelectorAll("input, textarea"))
    )) {
      if (el === pw || extraPasswordInputs.some((extra) => extra === el)) continue;
      if (el === chosen.usernameInput && input.password === usernameValue) {
        continue;
      }
      if (el === emailField && input.password === (input.email ?? "").trim()) {
        continue;
      }
      if (
        (isHtmlInputOfOwnRealm(el) || el instanceof HTMLTextAreaElement) &&
        el.value === input.password
      ) {
        recipients.push(el as HTMLInputElement);
      }
    }
    return recipients;
  };
  const tampered = collectLengthChanged().concat(collectSentinelRecipients());
  if (tampered.length > 0) {
    clearTouched();
    for (const el of tampered) {
      clearField(el);
    }
    return { ok: false, reasonCode: "unexpected_field_change", stamps };
  }

  // T21/A-AC-04: mark the credential fields so later observations report
  // [credential] for their values — including show-password-toggled
  // (type=text) fields the sanitizer alone would not mask.
  if (chosen.usernameInput) {
    chosen.usernameInput.setAttribute("data-mb-cred", "1");
  }
  if (emailField) {
    emailField.setAttribute("data-mb-cred", "1");
  }
  pw.setAttribute("data-mb-cred", "1");
  for (const extra of extraPasswordInputs) {
    extra.setAttribute("data-mb-cred", "1");
  }

  // Keep the verified fields filled and masked while the user completes
  // the site's own CAPTCHA. A response already issued by the site allows
  // the normal submission path.
  if (hasPendingSiteVerification(chosen.form)) {
    return { ok: false, reasonCode: "captcha_in_form", stamps };
  }

  // --- Submit through the password field's own form (A-FR-18) ----------------
  // B08: focus checks consult the element's OWN document (frame fields),
  // and a FAILED focus check clears the credential and refuses — the
  // enclosing result must never report ok:true with populated fields.
  const submit = (): boolean => {
    const pwDoc = pw.ownerDocument ?? document;
    if (input.submitVia === "enter" || !pw.form) {
      // Focus checks around submission (A-FR-19); requestSubmit is the
      // trusted-path equivalent of pressing Enter inside the field.
      pw.focus();
      if (pwDoc.activeElement !== pw) {
        return false; // focus stolen — refuse rather than submit blind
      }
    }
    if (pw.form) {
      pw.form.requestSubmit();
    } else {
      const frameWin = pw.ownerDocument?.defaultView ?? window;
      pw.dispatchEvent(
        new (frameWin as unknown as { KeyboardEvent: typeof KeyboardEvent })
          .KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      );
    }
    return true;
  };
  const submitted = submit();
  if (!submitted) {
    clearTouched();
    return { ok: false, reasonCode: "submit_focus_lost", stamps };
  }
  if (pw.ownerDocument?.activeElement === pw) {
    pw.blur();
  }

  return {
    ok: true,
    reasonCode: null,
    stamps,
    // T21: fingerprint the fields we actually used so the recipe can be
    // saved and reused next time.
    formAction: chosen.form.getAttribute("action"),
    filledFields: {
      username: chosen.usernameInput
        ? stampOf(chosen.usernameInput)
        : (input.usernameField ?? "username"),
      password: stampOf(pw),
    },
  };
}

/** The fill body's result — carried to the worker verbatim (values never). */
export interface LoginFillPageResult {
  ok: boolean;
  reasonCode?: string | null;
  stamps?: string[];
  /** T21: form action for recipe learning. */
  formAction?: string | null;
  filledFields?: { username: string; password: string };
  usernameOnlySubmitted?: boolean;
}

/** Outcome probe — also a real function (T02). */
export function loginOutcomeProbePageFunction(): {
  documentLoading: boolean;
  passwordStillVisible: boolean;
  onLoginPath: boolean;
  /** R-PROBE-01: error text scoped to the LOGIN FORM, not the page. */
  formErrorText: string;
  url: string;
} {
  const visible = (el: Element): boolean => {
    if (!(el instanceof Element)) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const password = Array.from(
    document.querySelectorAll('input[type="password"]')
  ).find(visible);
  const passwordStillVisible = password !== undefined;
  // R-PROBE-01: the error region is searched AROUND THE LOGIN FORM (the
  // submitted form first, then its container) — a page-wide
  // `[class*="error"]`/`[role="alert"]` element on the DESTINATION page
  // (banners, a11y containers, cookie notices) must never classify a
  // successful redirect as a rejected credential.
  let formErrorText = "";
  if (password) {
    const form = password.closest("form");
    const scope = (form?.parentElement ?? form ?? document) as
      | Element
      | Document;
    const errorRegion = scope.querySelector(
      '[class*="error" i], [role="alert"], [class*="alert" i]'
    );
    formErrorText =
      errorRegion && visible(errorRegion)
        ? (errorRegion.textContent || "").trim().slice(0, 200)
        : "";
  }
  const path = location.pathname.toLowerCase();
  const onLoginPath = /login|sign[-_]?in|auth|session/.test(path);
  return {
    documentLoading: document.readyState === "loading",
    passwordStillVisible,
    onLoginPath,
    formErrorText,
    url: location.href,
  };
}

export class LoginFormFiller {
  /**
   * Fill + submit with the Layer A/B rules. The password never leaves this
   * call; the returned stamps let the observation sanitizer mask the fields.
   */
  public async fill(
    page: LoginFillPageLike,
    target: LoginFillTarget
  ): Promise<LoginFillResult> {
    const registrationUrl = target.mode === "register" ? page.url() : null;
    // T21/A-FR-21: bounded two-step login loop (max 3 pages). A
    // username-only page is submitted, then the password round runs on
    // the page that follows.
    let fillResult: Awaited<ReturnType<typeof fillLoginPageFunction>> = {
      ok: false,
      reasonCode: "form_not_found",
    };
    let usernameFilled = false;
    for (let round = 0; round < 3; round++) {
      // F10: the takeover check runs before EVERY round — the entry
      // guard alone cannot protect an already accepted multi-round
      // login against a mid-fill takeover.
      fillResult = await fillCurrentForm(page, target, usernameFilled);
      if (!fillResult.ok) {
        return {
          outcome: "unknown",
          reasonCode: fillResult.reasonCode ?? null,
          filledFieldStamps: fillResult.stamps ?? [],
        };
      }
      if (fillResult.usernameOnlySubmitted) {
        usernameFilled = true;
        // F09: wait for an ACTUAL transition (bounded) instead of a
        // fixed sleep; a page that never transitions is caught by the
        // in-page resubmission guard on the next round.
        const urlBefore = page.url();
        const waitDeadline = Date.now() + 4_000;
        while (Date.now() < waitDeadline && page.url() === urlBefore) {
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
        continue;
      }
      break; // full fill succeeded — proceed to outcome detection
    }
    if (fillResult.usernameOnlySubmitted) {
      // All rounds were username-only: treat as challenge (2FA/flow change).
      return {
        outcome: "challenge",
        reasonCode: "two_step_flow_incomplete",
        filledFieldStamps: fillResult.stamps ?? [],
      };
    }
    return this.finishFill(page, target, fillResult, registrationUrl);
  }

  private async finishFill(
    page: LoginFillPageLike,
    target: LoginFillTarget,
    fillResult: LoginFillPageResult,
    registrationUrl: string | null
  ): Promise<LoginFillResult> {
    const outcome = await classifyOutcome(page, fillResult, registrationUrl);
    if ("loginUrl" in outcome) {
      if (page.url() !== outcome.loginUrl) {
        return { outcome: "unknown", reasonCode: "form_not_found", filledFieldStamps: [] };
      }
      return this.fill(page, {
        ...target,
        mode: "login",
        recipeStep: null,
        usernameField: null,
        passwordField: null,
      });
    }
    return outcome;
  }
}

async function fillCurrentForm(
  page: LoginFillPageLike,
  target: LoginFillTarget,
  usernameFilled: boolean
): Promise<LoginFillPageResult> {
  const url = page.url();
  const deadline = Date.now() + 2_000;
  const formOptions = {
    mode: target.mode,
    allowedDomainSuffixes: [...target.allowedDomainSuffixes],
    submitVia: target.recipeStep?.submitVia ?? ("form" as const),
    usernameField: target.usernameField ?? target.recipeStep?.usernameField ?? null,
    passwordField: target.passwordField ?? target.recipeStep?.passwordField ?? null,
    usernameFilled,
  };
  // A managed widget may finish on its own. Give it a short window while
  // keeping credential entry and form submission in the normal fill path.
  while (
    !target.skipSiteVerificationCheck &&
    !target.shouldAbort?.() &&
    page.url() === url
  ) {
    const probe = await page.evaluate<LoginFillPageResult>(fillLoginPageFunction, {
      ...formOptions,
      username: "",
      password: "",
      probeSiteVerification: true,
    });
    if (probe.reasonCode !== "captcha_in_form" || Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 125));
  }
  if (target.shouldAbort?.()) {
    return { ok: false, reasonCode: "fill_aborted_user_control" };
  }
  if (page.url() !== url) {
    return { ok: false, reasonCode: "form_not_found" };
  }
  return page.evaluate<LoginFillPageResult>(fillLoginPageFunction, {
    ...formOptions,
    username: target.username,
    password: target.password,
    email: target.email ?? null,
    skipSiteVerificationCheck: target.skipSiteVerificationCheck === true,
  });
}

/**
 * Bounded outcome detection (A-FR-09, R-PROBE-01/02): success is the
 * password field GONE and off the login path — a page-wide alert on the
 * destination page never blocks it. A wrong credential stays on the form
 * with an error INSIDE the form's container; everything else hands off.
 * The window is 15s — proxied/slow sites take longer than the old 5s to
 * complete the POST→redirect→render round trip, and the old deadline
 * classified a SUCCEEDING login as login_outcome_unknown (failed +
 * cooldown + manual handoff).
 */
async function classifyOutcome(
  page: LoginFillPageLike,
  fill: LoginFillPageResult,
  registrationUrl: string | null
): Promise<LoginFillResult | { loginUrl: string }> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const probe = await page.evaluate<LoginOutcomeProbe>(loginOutcomeProbePageFunction)
      .catch((error: unknown): null => {
        // A form submission can replace the execution context while this
        // read-only probe is in flight. Probe the new page without resubmitting.
        if (error instanceof Error && /execution context was destroyed|cannot find context with specified id/i.test(error.message)) {
          return null;
        }
        throw error;
      });
    if (probe && !probe.documentLoading) {
      const loginUrl = postRegistrationLoginUrl(registrationUrl, probe);
      if (loginUrl) return { loginUrl };
      const outcome = outcomeFromProbe(probe, fill);
      if (outcome) return outcome;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return {
    outcome: "unknown",
    reasonCode: "login_outcome_unknown",
    filledFieldStamps: fill.stamps ?? [],
  };
}

type LoginOutcomeProbe = ReturnType<typeof loginOutcomeProbePageFunction>;

function postRegistrationLoginUrl(
  registrationUrl: string | null,
  probe: LoginOutcomeProbe
): string | null {
  if (!registrationUrl || !probe.passwordStillVisible) return null;
  const registration = new URL(registrationUrl);
  const current = new URL(probe.url);
  if (current.origin !== registration.origin || current.pathname === registration.pathname) {
    return null;
  }
  // Only continue from a same-origin redirect to a plain sign-in route.
  return /(?:^|\/)(?:log[-_]?in|sign[-_]?in)\/?$/i.test(current.pathname) ? probe.url : null;
}

function outcomeFromProbe(
  probe: LoginOutcomeProbe,
  fill: LoginFillPageResult
): LoginFillResult | null {
  if (!probe.passwordStillVisible) {
    if (!probe.onLoginPath) return successResult(fill);
    return {
      outcome: "challenge",
      reasonCode: "challenge_2fa",
      filledFieldStamps: fill.stamps ?? [],
    };
  }
  if (probe.formErrorText) {
    return {
      outcome: "wrong_credential",
      reasonCode: "wrong_password",
      filledFieldStamps: fill.stamps ?? [],
    };
  }
  return null;
}

/** T21: the learned-recipe payload rides a verified success. */
function successResult(
  fill: Awaited<ReturnType<typeof fillLoginPageFunction>>
): LoginFillResult {
  return {
    outcome: "success",
    reasonCode: null,
    filledFieldStamps: fill.stamps ?? [],
    ...(fill.formAction !== undefined && fill.filledFields
      ? {
          recipe: {
            formAction: fill.formAction,
            usernameField: fill.filledFields.username,
            passwordField: fill.filledFields.password,
          },
        }
      : {}),
  };
}

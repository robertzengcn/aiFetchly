import { expect, test, type Page } from "@playwright/test";
import {
  fillLoginPageFunction,
  LoginFormFiller,
  type LoginFillPageLike,
} from "@/childprocess/managed-browser/LoginFormFiller";

function workerPage(page: Page): LoginFillPageLike {
  return {
    url: (): string => page.url(),
    evaluate: <T>(script: unknown, ...args: unknown[]): Promise<T> =>
      page.evaluate(script as (input: unknown) => T, args[0]),
  };
}

/**
 * T28 A-AC-02/03/04: deterministic sign-in E2E against a local fake site.
 * Harness: the deterministic HTTPS fixture at https://localhost:8443/login
 * (decoy search box + one real login form; submitted values are echoed as
 * JSON so assertions are exact without any real credential).
 *
 * Driver: the WORKER-EQUIVALENT invocation — the spec evaluates the REAL
 * production `fillLoginPageFunction` (the exact page function the managed
 * browser worker executes, T02) against the fixture page, with the seeded
 * credential. The cooldown test documents the app-service layer that a
 * full app-run harness must drive (A-FR-10 lives in
 * BrowserCredentialLoginService, not in the page function).
 */
test.describe("browser sign-in E2E (deterministic fixture)", () => {
  const SENTINEL = "e2e-sentinel-password-7f3a";
  const BASE = "https://localhost:8443";

  test.beforeEach(async ({ page }) => {
    // The harness seed API records the saved account for example.test with
    // the sentinel password; the driver reads it back to fill the form.
    await page.request.post(`${BASE}/__e2e__/seed`, {
      data: {
        account: { user: "e2e-user@example.test", password: SENTINEL },
        // The fixture's REAL registrable domain is localhost — the seed
        // must match what the filler's Layer A host check verifies.
        site: { registrableDomain: "localhost", loginUrl: `${BASE}/login` },
      },
    });
  });

  test("fills the real password field only, never the decoy", async ({
    page,
  }) => {
    await page.goto(`${BASE}/login`);
    const password = page.locator('input[type="password"]');
    await expect(password).toHaveCount(1);

    // The seeded credential comes back from the harness (A-FR-08 shape).
    const seed = (await (
      await page.request.get(`${BASE}/__e2e__/seed`)
    ).json()) as {
      account: { user: string; password: string };
    };
    expect(seed.account.password).toBe(SENTINEL);

    // Worker-equivalent invocation: the REAL production page function runs
    // in the page against the REAL fixture DOM (Layer A checks, autocomplete
    // preference, per-field readback, data-mb-cred stamping).
    const fillResult = (await page.evaluate(fillLoginPageFunction, {
      mode: "login" as const,
      allowedDomainSuffixes: ["localhost"],
      username: seed.account.user,
      password: seed.account.password,
      submitVia: "form" as const,
    })) as { ok: boolean; stamps?: string[] };
    expect(fillResult.ok).toBe(true);
    expect(fillResult.stamps).toEqual(["username", "password"]);
    // The credential fields are stamped for observation masking (A-AC-04).
    await expect(page.locator('input[name="password"]')).toHaveAttribute(
      "data-mb-cred",
      "1"
    );
    await expect(page.locator('input[name="username"]')).toHaveAttribute(
      "data-mb-cred",
      "1"
    );

    // The fill landed in the password field, not the decoy search box.
    await expect(page.locator('input[name="search"]')).toHaveValue("");
    await expect(password).not.toHaveValue("");

    // The submitted request reached the fixture with the exact sentinel.
    const submitted = await page.request.get(`${BASE}/__e2e__/last-submit`);
    expect(await submitted.json()).toMatchObject({
      username: "e2e-user@example.test",
      password: SENTINEL,
    });

    // A-FR-01: the sentinel must never appear in rendered page text outside
    // the password field value (transcript/log checks live in unit suites).
    const bodyText = await page.locator("body").innerText();
    expect(bodyText).not.toContain(SENTINEL);
  });

  // R-REG-01: a dev.to-SHAPED signup form (bare Username field BEFORE an
  // Email field with autocomplete="email"; two password fields) must place
  // the username value in the USERNAME field and the companion email in
  // the EMAIL field — the old autocomplete-first ranking typed the
  // username into the email box, and the site rejected the form (which
  // surfaced as a wrong-password handoff asking the user to sign in
  // manually right after they had just typed their credentials).
  test("places the username and email in their own signup fields", async ({
    page,
  }) => {
    await page.goto(`${BASE}/signup`);

    const fillResult = (await page.evaluate(fillLoginPageFunction, {
      mode: "register" as const,
      allowedDomainSuffixes: ["localhost"],
      username: "aifetchly",
      password: SENTINEL,
      email: "david@aiagentlnc.com",
      submitVia: "form" as const,
    })) as { ok: boolean; stamps?: string[] };
    expect(fillResult.ok).toBe(true);
    expect(fillResult.stamps).toEqual([
      "user[username]",
      "user[email]",
      "user[password]",
      "user[password_confirmation]",
    ]);

    await expect(page.locator('input[name="user[username]"]')).toHaveValue(
      "aifetchly"
    );
    await expect(page.locator('input[name="user[email]"]')).toHaveValue(
      "david@aiagentlnc.com"
    );
    await expect(page.locator('input[name="user[password]"]')).toHaveValue(
      SENTINEL
    );
    await expect(
      page.locator('input[name="user[password_confirmation]"]')
    ).toHaveValue(SENTINEL);
    await expect(page.locator('input[name="user[name]"]')).toHaveValue("");

    // The submitted request carries the SEPARATE values (never merged).
    const submitted = await page.request.get(`${BASE}/__e2e__/last-submit`);
    expect(await submitted.json()).toMatchObject({
      username: "aifetchly",
      email: "david@aiagentlnc.com",
      password: SENTINEL,
      passwordConfirmation: SENTINEL,
    });
  });

  test("prefills the signup form and leaves human verification to the user", async ({ page }) => {
    await page.goto(`${BASE}/signup`);
    const { count: countBefore } = (await (
      await page.request.get(`${BASE}/__e2e__/submit-count`)
    ).json()) as { count: number };
    // Inject a Turnstile-shaped widget with an EMPTY response token into
    // the login form (the same markup the production pages ship).
    await page.evaluate(() => {
      const form = document.getElementById("new_user") as HTMLFormElement;
      const widget = document.createElement("div");
      widget.className = "cf-turnstile";
      const token = document.createElement("input");
      token.type = "hidden";
      token.name = "cf-turnstile-response";
      widget.appendChild(token);
      form.prepend(widget);
    });

    const fillResult = await new LoginFormFiller().fill(workerPage(page), {
      mode: "register" as const,
      allowedDomainSuffixes: ["localhost"],
      username: "e2e-user",
      email: "e2e-user@example.test",
      password: SENTINEL,
      recipeStep: null,
    });
    expect(fillResult.outcome).toBe("unknown");
    expect(fillResult.reasonCode).toBe("captcha_in_form");

    await expect(page.locator('input[name="user[username]"]')).toHaveValue("e2e-user");
    await expect(page.locator('input[name="user[email]"]')).toHaveValue("e2e-user@example.test");
    const password = page.locator('input[name="user[password]"]');
    await expect(password).toHaveValue(SENTINEL);
    await expect(password).toHaveAttribute("data-mb-cred", "1");
    await expect(page.locator('input[name="user[password_confirmation]"]')).toHaveValue(SENTINEL);
    await expect(page.locator('input[name="cf-turnstile-response"]')).toHaveValue("");
    const { count: countAfter } = (await (
      await page.request.get(`${BASE}/__e2e__/submit-count`)
    ).json()) as { count: number };
    expect(countAfter).toBe(countBefore);
  });

  test("submits once when the site completes automatic verification shortly after sign-in starts", async ({ page }): Promise<void> => {
    await page.goto(`${BASE}/login`);
    const { count: countBefore } = (await (
      await page.request.get(`${BASE}/__e2e__/submit-count`)
    ).json()) as { count: number };
    await page.evaluate((): void => {
      const form = document.querySelector<HTMLFormElement>("#login")!;
      const widget = document.createElement("div");
      widget.className = "cf-turnstile";
      const response = document.createElement("input");
      response.type = "hidden";
      response.name = "cf-turnstile-response";
      widget.appendChild(response);
      form.prepend(widget);
      // Simulate a response issued asynchronously by this local test site.
      window.setTimeout(() => { response.value = "fixture-issued"; }, 600);
      form.addEventListener("submit", () => {
        form.remove();
        history.replaceState(null, "", "/welcome");
      });
    });

    const fillResult = await new LoginFormFiller().fill(workerPage(page), {
      mode: "login",
      allowedDomainSuffixes: ["localhost"],
      recipeStep: null,
      username: "e2e-user@example.test",
      password: SENTINEL,
    });

    expect(fillResult.outcome).toBe("success");
    await expect.poll(async (): Promise<number> => {
      const result = await page.request.get(`${BASE}/__e2e__/submit-count`);
      const { count } = (await result.json()) as { count: number };
      return count;
    }).toBe(countBefore + 1);
  });

  test("signs in with the account email when registration leads to a login form", async ({ page }): Promise<void> => {
    const loginEmail = "new-account@example.test";
    await page.goto(`${BASE}/register-then-login`);

    const result = await new LoginFormFiller().fill(workerPage(page), {
      mode: "register",
      allowedDomainSuffixes: ["localhost"],
      recipeStep: null,
      username: "new-account",
      email: loginEmail,
      password: SENTINEL,
    });

    expect(result.outcome).toBe("success");
    await expect(page).toHaveURL(`${BASE}/dashboard`);
  });

  // F23 (documented boundary): the cooldown is enforced by
  // BrowserCredentialLoginService (app process, A-FR-10) — driving it E2E
  // requires the Electron-launch harness with the app's account store.
  // The cooldown itself is covered by the unit suite
  // (test/vitest/main/browserLogin/credentialCard.test.ts, F12 concurrent
  // reservation test).
  test.fixme(
    "a wrong password hands off and is not retried within the cooldown",
    async () => {
      // Requires the app-run harness: seed a WRONG password, drive
      // browser_sign_in through the app, assert exactly one submit and a
      // cooldown refusal on immediate retry.
    }
  );
});

/**
 * F23: deterministic HTTPS fixture site for the browser E2E specs.
 *
 * Serves https://localhost:8443 with:
 *   - `/login`  — one DECOY search box + one real login form (username +
 *                 password with a show-password toggle); the form POSTs to
 *                 /__e2e__/submit and re-renders;
 *   - `/search?q=` — a trivial search results page;
 *   - `/__e2e__/seed` (POST) — records the seeded account/site;
 *   - `/__e2e__/mode` (POST) — `{ reject: true }` makes every login fail;
 *   - `/__e2e__/last-submit` (GET) — the last submitted credential JSON;
 *   - `/__e2e__/submit-count` (GET) — how many times the form submitted.
 *
 * No real credential ever transits: the specs use a sentinel string.
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import https from "node:https";

/** F23: handle to the running loopback fixture. */

const LOGIN_PAGE_HTML = `<!doctype html>
<html><head><title>Example Login</title></head>
<body>
  <form role="search" action="/search" method="get">
    <input type="text" name="search" placeholder="Search (decoy)" autocomplete="off">
    <button type="submit">Search</button>
  </form>
  <form id="login" action="/__e2e__/submit" method="post">
    <input type="text" name="username" autocomplete="username">
    <input type="password" name="password" autocomplete="current-password">
    <button type="button" id="show-pw">Show</button>
    <button type="submit">Sign in</button>
  </form>
  <script>
    document.getElementById("show-pw").addEventListener("click", () => {
      const pw = document.querySelector('input[name="password"]');
      pw.type = pw.type === "password" ? "text" : "password";
    });
    document.getElementById("login").addEventListener("submit", (event) => {
      event.preventDefault();
      const payload = {
        username: document.querySelector('input[name="username"]').value,
        password: document.querySelector('input[name="password"]').value,
      };
      fetch("/__e2e__/submit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
    });
  </script>
</body></html>`;

// R-REG-01: a DEV.TO-SHAPED signup page — the registration form has a bare
// Username field (NO autocomplete) BEFORE an Email field (type="email" +
// autocomplete="email") and TWO password fields. With the old field
// ranking (autocomplete first) the USERNAME value was typed into the
// EMAIL field, corrupting both values.
const SIGNUP_PAGE_HTML = `<!doctype html>
<html><head><title>Example Signup</title></head>
<body>
  <form role="search" action="/search" method="get">
    <input type="text" name="q" placeholder="Search (decoy)" autocomplete="off">
    <button type="submit">Search</button>
  </form>
  <form id="new_user" action="/__e2e__/submit" method="post">
    <input type="text" name="user[name]" id="user_name" aria-label="Name">
    <input type="text" name="user[username]" id="user_username" aria-label="Username">
    <input type="email" name="user[email]" id="user_email" autocomplete="email" aria-label="Email">
    <input type="password" name="user[password]" id="user_password" autocomplete="current-password">
    <input type="password" name="user[password_confirmation]" id="user_password_confirmation" autocomplete="current-password">
    <button type="submit">Sign up</button>
  </form>
  <script>
    document.getElementById("new_user").addEventListener("submit", (event) => {
      event.preventDefault();
      const value = (name) =>
        document.querySelector('input[name="' + name + '"]').value;
      const payload = {
        username: value("user[username]"),
        name: value("user[name]"),
        email: value("user[email]"),
        password: value("user[password]"),
        passwordConfirmation: value("user[password_confirmation]"),
      };
      fetch("/__e2e__/submit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
    });
  </script>
</body></html>`;

const SEARCH_PAGE_HTML = (q) => `<!doctype html><html><head><title>Search</title></head>
<body><h1>Results for ${q}</h1><ul><li>Result one</li><li>Result two</li></ul>
<input type="text" name="search" value="${q}"></body></html>`;

const STATIC_PAGE_BUILDERS = new Map([
  ["/login", () => LOGIN_PAGE_HTML],
  ["/signup", () => SIGNUP_PAGE_HTML],
  ["/search", (q) => SEARCH_PAGE_HTML(q)],
]);
/**
 * @param {number} [requestedPort]
 * @returns {Promise<{ port: number, close: () => Promise<void> }>}
 */
export function startFakeLoginSite(
  /** F23: bind an explicit port (the specs hardcode 8443); 0 = ephemeral. */
  requestedPort = 0
) {
  let lastSubmit = null;
  let submitCount = 0;
  let rejectLogins = false;
  // F23: the seed the specs injected (account + site) — the app-hook layer
  // reads it back with GET /__e2e__/seed.
  let lastSeed = null;
  // F23: the read-only state endpoints, as a lookup — the request handler
  // stays flat as endpoints are added.
  const stateReads = new Map([
    ["/__e2e__/last-submit", () => lastSubmit ?? {}],
    ["/__e2e__/submit-count", () => ({ count: submitCount })],
    ["/__e2e__/seed", () => lastSeed ?? {}],
  ]);

  // F23: a locally generated self-signed pair via openssl (present in
  // the project's Git Bash environment) — the fixture is loopback only
  // and every consumer disables verification.
  const keyPath = path.join(os.tmpdir(), `e2e-fixture-key-${process.pid}.pem`);
  const certPath = path.join(os.tmpdir(), `e2e-fixture-cert-${process.pid}.pem`);
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "365",
      "-nodes",
      "-subj",
      "/CN=localhost",
    ],
    { stdio: "ignore" }
  );
  const server = https.createServer(
    {
      key: fs.readFileSync(keyPath, "utf8"),
      cert: fs.readFileSync(certPath, "utf8"),
      rejectUnauthorized: false,
    },
    (req, res) => {
      const url = new URL(req.url ?? "/", "https://localhost");
      const sendJson = (code, body) => {
        res.writeHead(code, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      // Shared body collector: one bounded JSON read for every POST
      // endpoint (malformed JSON is reported as null, never thrown).
      const readJsonBody = (fallback, onBody) => {
        let raw = "";
        req.on("data", (chunk) => {
          raw += String(chunk);
        });
        req.on("end", () => {
          let parsed = null;
          try {
            parsed = JSON.parse(raw || fallback);
          } catch {
            parsed = null;
          }
          onBody(parsed);
        });
      };

      if (req.method === "POST" && url.pathname === "/__e2e__/mode") {
        readJsonBody("{}", (parsed) => {
          rejectLogins = parsed?.reject === true;
          sendJson(200, { reject: rejectLogins });
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/__e2e__/submit") {
        readJsonBody("{}", (parsed) => {
          submitCount++;
          lastSubmit = parsed;
          // The fixture never stores real credentials beyond the sentinel
          // echo the specs assert on.
          sendJson(200, { ok: !rejectLogins });
        });
        return;
      }

      if (req.method === "GET" && stateReads.has(url.pathname)) {
        sendJson(200, stateReads.get(url.pathname)());
        return;
      }

      if (req.method === "POST" && url.pathname === "/__e2e__/seed") {
        // The harness records the seed; the app-side hook consumes it.
        readJsonBody("null", (parsed) => {
          lastSeed = parsed;
          sendJson(200, { seeded: lastSeed !== null });
        });
        return;
      }

      // Static/derived pages: a lookup keeps the request handler flat.
      const staticPage = STATIC_PAGE_BUILDERS.get(url.pathname);
      if (staticPage) {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(staticPage(url.searchParams.get("q") ?? ""));
        return;
      }

      sendJson(404, { error: "not_found" });
    }
  );

  return new Promise((resolve) => {
    server.listen(requestedPort, "127.0.0.1", () => {
      const port = server.address().port;
      resolve({
        port,
        close: () =>
          new Promise((resolveClose) =>
            server.close(() => {
              for (const file of [keyPath, certPath]) {
                try {
                  fs.unlinkSync(file);
                } catch {
                  /* best-effort cleanup */
                }
              }
              resolveClose();
            })
          ),
      });
    });
  });
}

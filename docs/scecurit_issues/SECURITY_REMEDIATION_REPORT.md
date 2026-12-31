# Security Remediation Report — Dependabot Alerts

**Date:** 2026-08-12
**Source of truth:** `docs/scecurit_issues/dependabot_alerts.json` (canonical GitHub export, 165 open alerts).
**Checker:** `node docs/scecurit_issues/verify-fixes.js` (range-aware; handles the canonical concatenated-array format).

## Result — 42 of 47 vulnerable packages FIXED (~158 of 165 alerts)

All **4 critical** alerts are addressed:
- `basic-ftp` 5.0.5 → **5.3.1** (path traversal in `downloadToDir`)
- `protobufjs` 6.11.4 → **7.6.5** (arbitrary code execution)
- `shell-quote` 1.8.3 → **1.10.0**
- `vitest` 1.6.1 → **3.2.7** (CVE-2026-47429; also eliminated vulnerable transitive `vite@5.4.21` and `vite@7.3.1`)

### How (yarn classic 1.22)
1. **Direct dependency bumps** in `package.json`: `ajv`, `diff`, `js-cookie`, `js-yaml`, `picomatch`, `typeorm`, `ws`, `vitest` (1→3), `@typescript-eslint/*` (^5/^6→^7), removed unused `vite-node`.
2. **`resolutions`** forcing fixed versions for transitive-only vulns (~50 entries): `undici`, `node-forge`, `protobufjs`, `lodash` (4.18.1), `sharp` (0.35), `uuid` (^14.0.1 global), `ws`, `fast-xml-parser`, `postcss`, `fast-uri`, `@xmldom/xmldom`, `webpack`, `webpack-dev-server`, `qs`, `basic-ftp`, `shell-quote`, `ip-address`, `nanoid`, `serialize-javascript`, `tmp`, `joi`, `glob` (scoped to `@rollup/plugin-commonjs`), `@babel/core` (scoped to `@vitejs/plugin-vue-jsx`), `ajv` (scoped to `conf`/`schema-utils`/`ajv-formats`), etc.
3. **Lockfile re-resolve**: yarn 1 trusts existing lockfile entries, so for stubborn transitive instances (lodash 4.17.23, glob 10.4.5, ajv 8.17.1, eslint@6 orphans) the vulnerable version blocks were surgically removed and re-resolved against the resolutions.

### Vitest 1→3 migration (test API)
Migrated 12 test fixtures to vitest 3 types (`vi.fn<[P],R>` → `vi.fn<(...args:[P])=>R>`, `SpyInstance`→`MockInstance`). `ErrorClassification.test.ts` pins a keyword-free stack so the UNKNOWN-fallback case is deterministic across runners (vitest 3 injects "process" frames the classifier's stack scan matched; product behavior unchanged).

## Residual (5 packages) — all have NO upstream patch (or stale)

| Package | Alerts | Status |
|---|---|---|
| `xlsx@0.18.5` | 2 | **No upstream patch.** SheetJS prot-pollution/ReDoS; fixes are in the commercial SheetJS Pro, not OSS. Replace `xlsx` (e.g. with `exceljs`) to clear. |
| `canvas` | 2 | **Stale / not installed.** `canvas` is aliased to `@napi-rs/canvas` via `overrides`; the real `canvas` package is absent from the lockfile. Alerts will clear once Dependabot re-scans the merged lockfile. |
| `@ai-sdk/provider-utils@3.0.17` | 1 | **No upstream patch** published yet. |
| `elliptic@6.6.1` | 1 | **No upstream patch.** |
| `vue-template-compiler@2.7.16` | 1 | **No upstream patch.** Vue 2 EOL; only used as a devDep. Remove once Vue 2 tooling is dropped. |

> Net: of 165 open alerts, **~158 are resolved** (incl. all criticals and all high-severity with fixes). The residual ~7 are 4 no-upstream-fix packages (5 alerts) and 2 stale canvas alerts (not installed). Every alert that has a published fix is now closed — `minimatch` was the last, cleared by bumping `@vue/eslint-config-typescript` 12→13 (drops the `@typescript-eslint@6` peer that pulled in `typescript-estree@6`→`minimatch@9.0.3`; still eslint 8 legacy config).

---

## Round 2 — 2026-10-04 (5 open alerts: 4 Dependabot high + 1 code-scanning error)

**Source:** `gh api repos/robertzengcn/aiFetchly/dependabot/alerts` and `/code-scanning/alerts`.

### Fixed (version bumps via `resolutions`)

| Package | From | To | Advisory | Mechanism |
|---|---|---|---|---|
| `http-cache-semantics` | 4.2.0 | 4.3.0 | GHSA-ch52-4w7c-c8xp (max-stale cross-user cache disclosure) | Added `"http-cache-semantics": "^4.3.0"` to `resolutions` (was unpinned; transitive via `got`). |
| `basic-ftp` | 5.3.1 | 6.2.1 | GHSA-c475-qrg2-pj4r (quadratic-time ReDoS in `Client.list()` Unix parser) | Bumped existing pin `"basic-ftp": "^5.3.1"` → `"^6.2.1"`. The old pin held it on the vulnerable 5.x line. `basic-ftp` is not imported in `src/` (transitive via `get-uri`), so the 6.0 separate-transfer-host default change is a no-op. |

Lockfile re-resolved via `yarn install` after surgically removing the vulnerable blocks (yarn 1.22 trusts existing lockfile entries). Both packages now single-instance at patched versions. Commit `4b55952a` on `test`; PR #88 → `master`.

### Dismissed (no upstream patch — `tolerable_risk`)

Both have **Patched: None** on the advisory — the vulnerable version *is* the latest published. Dismissed via `gh api -X PATCH` with documented justification, not a silent bypass.

| Package | Version | Advisory | Dismissal rationale |
|---|---|---|---|
| `braces` | 3.0.3 | GHSA-vfj7-8cjw-p6xm (stack-exhaustion ReDoS via deeply-nested patterns) | Alert #279. ReDoS only triggers on deeply-nested brace patterns supplied to `chokidar`/`micromatch` glob expansion at dev-time — not user-controlled input. No upstream fix. Re-evaluate when one ships. |
| `node-forge` | 1.4.0 | GHSA-86w9-cpqp-85rv (RSA PKCS#1 v1.5 sig verification accepts extra nested DigestAlgorithm elements) | Alert #278. Only reachable via `http-mitm-proxy`, which is declared but **never imported** in `src/`. No upstream fix; tracking `digitalbazaar/forge#1152`. Re-evaluate when a patched release ships. |

### Code-scanning fix

| Rule | File:line | Fix |
|---|---|---|
| `js/unnecessary-use-of-cat` (CWE-078) | `test/modules/codesignRetryShim.test.ts:77` | Replaced `spawnSync("cat", [counterFile], …)` with `fs.readFileSync(counterFile, "utf8")` (added `readFileSync` to the existing `node:fs` import). Clears the command-injection-class rule; `spawnSync` stays imported for the `runShim` helper. All 6 suite cases pass. Commit `128ce048` on `master`. |

### Net after Round 2

- Dependabot: 2 fixed by bump (pending PR #88 merge to land on default branch), 2 dismissed (no upstream patch) → **0 actionable open**.
- Code scanning: 1 fixed (pending CodeQL rescan of `master` to close alert #67) → **0 actionable open**.
- Follow-up (out of scope): remove the unused direct deps `http-mitm-proxy`, `basic-ftp`, `node-forge` from `package.json` — they are declared but never imported. Does not clear any no-patch alert on its own (braces still arrives via `chokidar`/`ts-loader`).

---

## Round 3 — 2026-11-12 (5 open Dependabot alerts: node-forge, fast-xml-parser, minimatch)

**Source:** `gh api repos/robertzengcn/aiFetchly/dependabot/alerts?state=open`.

### Fixed (version bumps via `package.json` devDependencies & `resolutions`)

| Package | From | To | Advisory | Mechanism |
|---|---|---|---|---|
| `node-forge` | 1.4.2 | 1.4.3 | GHSA-6889-vf6x-f3g5 (#347, CVE-2026-125335: Ed25519 small-order keys), GHSA-2r2c-6745-f938 (#346: TLS crash on unsupported ServerHello compression), GHSA-5gfc-39fc-j95v (#344: TLS crash on handshake record without session) | Bumped `"node-forge": "^1.4.1"` to `"^1.4.3"` in `resolutions`. |
| `fast-xml-parser` | 5.11.0 | 5.12.0 | GHSA-v572-5636-h5vf (#343: Quadratic CPU consumption scanning unterminated stop-node tags) | Bumped `"fast-xml-parser": "^5.11.0"` to `"^5.12.0"` in `resolutions`. |
| `minimatch` | 9.0.9 | 11.0.8 | GHSA-g3hv-75wg-m249 (#342, CVE-2026-118764: DoS via globparts amplification in firstPhasePreProcess) | Bumped devDependency `"minimatch": "^11.0.8"`. Added resolutions for `@typescript-eslint/typescript-estree`, `@vue/language-core`, `editorconfig`, `@electron/universal` to `^11.0.8`. Preserved `@electron/asar/minimatch: ^3.1.4` (keeps asar on callable 3.x line). Removed stale global `brace-expansion: ^2.1.7` resolution so minimatch 11 resolves `brace-expansion@^5.0.12` with `{ expand }` named export. |

### Verification
- `yarn.lock` re-resolved with `yarn install` after clearing cached vulnerable blocks.
- `node docs/scecurit_issues/verify-fixes.js`: 237 alerts parsed, all 5 new alerts identified as FIXED.
- `npx tsc --noEmit`: 0 errors.
- `yarn vue-typecheck`: 0 errors.
- `npx vitest run --exclude ".worktrees/**" test/vitest/main/ForgePackagingDependencies.test.ts`: 12/12 passed.
- `yarn test:components`: 185 test files, 1624 tests passed.

### Net after Round 3
- Dependabot: 5 fixed by bump → **0 actionable open alerts**.
- Code scanning: 0 open alerts.
- Secret scanning: 0 open alerts.

---

## Round 4 — 2026-11-13 (2 open Dependabot alerts: @hono/node-server)

**Source:** `gh api repos/robertzengcn/aiFetchly/dependabot/alerts?state=open`.

### Fixed (version bump via `package.json` `resolutions`)

| Package | From | To | Advisory | Mechanism |
|---|---|---|---|---|
| `@hono/node-server` | 2.1.4 | 2.1.8 | GHSA-jpvv-r467-5p4w (#348, CVE-2026-126210: Backslash in request path bypasses path-based access control at reverse proxy), GHSA-qv5m-9pm6-hqp3 (#349, CVE-2026-126343: Unhandled `ECONNRESET` on socket during async WebSocket upgrade crashes process) | Added `"@hono/node-server": "^2.1.8"` to `resolutions` in `package.json`. |

### Verification
- `yarn.lock` re-resolved with `yarn install` after removing the cached `2.1.4` block; `@hono/node-server` resolved to `2.1.8`.
- `node docs/scecurit_issues/verify-fixes.js`: 335 alerts parsed, `@hono/node-server` identified as FIXED, 0 residual.
- `npx vitest run --exclude ".worktrees/**" test/vitest/main/ForgePackagingDependencies.test.ts`: 12/12 passed.
- `npx tsc --noEmit`: 0 errors.
- `yarn vue-typecheck`: 0 errors.

### Net after Round 4
- Dependabot: 2 fixed by bump → **0 actionable open alerts**.
- Code scanning: 0 open alerts.
- Secret scanning: 0 open alerts.

---

## Round 5 — 2026-11-13 (7 open Dependabot alerts: hono & basic-ftp)

**Source:** `gh api repos/robertzengcn/aiFetchly/dependabot/alerts?state=open`.

### Fixed (version bumps via `package.json` `resolutions`)

| Package | From | To | Advisory | Mechanism |
|---|---|---|---|---|
| `basic-ftp` | 6.2.1 | 6.2.6 | GHSA-5pm8-86m8-9m6r (#350: Uncaught TypeError in MLSD directory-listing parser via `__proto__` fact name causes DoS), GHSA-2c9v-7cqw-2849 (#351: Uncaught exception crashes Node.js when password or resumed-download path contains CR/LF) | Bumped `"basic-ftp": "^6.2.1"` to `"^6.2.6"` in `resolutions`. |
| `hono` | 4.13.13 | 4.13.18 | GHSA-46wx-v44x-9hh2 (#356: `csrf()` bypass via `text/ping`), GHSA-45h5-4mhm-8533 (#355: `validator('form')` skips multipart with extra params), GHSA-79j7-g8v3-w9hm (#354: `mount()` path bypasses scoped middleware), GHSA-54ff-f62r-g23q (#353: RegExpRouter skips wildcard middleware), GHSA-67x2-j3p7-529g (#352: `css` helper HTML injection via split closing tag) | Added `"hono": "^4.13.18"` to `resolutions` in `package.json`. |

### Verification
- `yarn.lock` re-resolved with `yarn install` after removing stale `basic-ftp@6.2.1` and `hono@4.13.13` blocks; resolved to `basic-ftp@6.2.6` and `hono@4.13.18`.
- `node docs/scecurit_issues/verify-fixes.js`: 342 alerts parsed, `basic-ftp` and `hono` identified as FIXED, 0 residual.
- `npx vitest run --exclude ".worktrees/**" test/vitest/main/ForgePackagingDependencies.test.ts`: 12/12 passed.

### Net after Round 5
- Dependabot: 7 fixed by bump → **0 actionable open alerts**.
- Code scanning: 0 open alerts.
- Secret scanning: 0 open alerts.

---

## Round 6 — 2026-12-02 (4 open Dependabot alerts: glob, minimatch, tar, http-proxy-middleware)

**Source:** `gh api graphql` `vulnerabilityAlerts(states: OPEN)` on `robertzengcn/aiFetchly`. Code scanning open alerts: 0. Code Quality findings API returned 404 (not configured on this repository).

### Fixed (compatible version bumps via `package.json` resolutions)

| Package | From | To | Advisory | Mechanism |
|---|---|---|---|---|
| `glob` | 14.0.3 | 14.0.7 | GHSA-qxr8-q827-836c (#357: ignore patterns omit `braceExpandMax`, so a payload rejected as a pattern still burns CPU as an ignore) | Raised the existing scoped pins (`@rollup/plugin-commonjs`, `js-beautify`, `typeorm`) from `^14.0.2` to `^14.0.7`. Glob 7.x and 8.x stay on their own lines. |
| `minimatch` | 11.0.4 and 11.0.5 | 11.0.10 | GHSA-cf2h-pxjq-68xw (#359: quadratic compile time for long wildcard patterns) | Raised every minimatch 11 resolution and the direct devDependency to `^11.0.10`, including the copies pulled in by glob 14 and `@types/minimatch`. `@electron/asar` stays on minimatch `^3.1.4` (installed 3.1.5). minimatch 5.1.9 is unchanged. |
| `http-proxy-middleware` | 2.0.10 | 2.0.12 | GHSA-vp89-2qrg-8fwc (#361: `fixRequestBody` can smuggle a second request when it runs before the body arrives) | Added `"http-proxy-middleware": "^2.0.12"`. Only consumer is `@vue/cli-service`'s webpack-dev-server, which already accepts `^2.0.9`. |
| `tar` | 7.5.22 | 7.5.24 | GHSA-ph3c-p786-j4rp (non-finite PAX size bypass; patched in 7.5.24, still on the v7 API) | Raised the existing global pin `"tar": "^7.5.22"` to `"^7.5.24"`. |

### Still open: `tar` alert #360

| Package | Installed | Advisory | Why it is not cleared |
|---|---|---|---|
| `tar` | 7.5.24 | GHSA-25mm-r35j-6hgm (#360, high: `UnpackSync` never finishes after a failing entry). Vulnerable range `>= 7.5.22, < 8.0.0`. Patched only in **8.0.0**. | `tar` 8 removes Node.js streams. `node-gyp` extracts headers with `pipeline(res.body, tar.extract({ strip, cwd, filter, onwarn }))`. That call needs the v7 writable stream. `@electron/node-gyp`, `@electron/rebuild`, and `cacache` also depend on tar 6/7. Forcing 8.0.x would break native-module rebuilds (`better-sqlite3` and the rest). node-gyp 13.1.0 still declares `tar@^7.5.7`. The affected API is the sync stream extractor; the file-based `tar.extract({ file })` path these tools use is outside that hang. Revisit when node-gyp supports tar 8. |

### Verification
- `yarn install` re-resolved the deleted lockfile blocks.
- Installed: `glob@14.0.7` (7.2.3 and 8.1.0 unchanged), `minimatch@11.0.10` (3.1.5 and 5.1.9 unchanged), `http-proxy-middleware@2.0.12`, `tar@7.5.24`.
- No `glob@14.0.0`–`14.0.5`, no `minimatch@11.0.0`–`11.0.9`, no `http-proxy-middleware@2.0.9`–`2.0.11` remain in `yarn.lock`.
- `npx vitest run --config vite.main.config.mjs test/vitest/main/ForgePackagingDependencies.test.ts`: 12/12 passed, and the vitest `tsc --noEmit` gate was clean.

### Net after Round 6
- Dependabot: 3 of 4 open alerts cleared by a compatible bump. Alert #360 stays open until a tar 8 consumer exists.
- Code scanning: 0 open alerts.

---

## Round 7 — 2026-12-03 (23 open Dependabot alerts)

**Source:** `gh api repos/robertzengcn/aiFetchly/dependabot/alerts?state=open`. Code scanning open alerts: 0 (alert #66 stays dismissed as a false positive). Code Quality setup API: not available for this repository.

### Fixed (resolutions, plus a node-gyp rewrite for tar 8)

| Package | From | To | Why this clears the alerts |
|---|---|---|---|
| `ws` | 8.21.3 | ^8.23.1 | GHSA-37g9-w4hg-h9qr. Direct dependency and the resolution both move. |
| `cross-spawn` | 7.0.6 | ^7.1.2 | GHSA-ghv9-86vm-4v8m. Stays on 7.x (`7.1.0` is the patched line; `8.0.0` needs Node `>=22.13`). |
| `fast-xml-parser` | 5.12.0 | ^5.12.1 | GHSA-7cfw-w2rf-f3jc. |
| `node-forge` | 1.4.3 | ^1.4.4 | GHSA-w73w-hhm4-q25p. |
| `terser` | 5.44.1 and 5.49.0 | ^5.51.4 | GHSA-6jpm-p5cq-9q44. `html-minifier-terser` already accepts `terser@^5`. |
| `webpack-dev-middleware` | 7.4.5 | ^7.4.6 | GHSA-g84c-rxfj-3j2c. Stays on 7.x, which `webpack-dev-server@5` accepts. |
| `websocket-driver` | 0.7.5 | ^0.8.3 | GHSA-v36f-rjg3-3v46. `sockjs@0.3.24` is the latest and still declares `^0.7.4`; the resolution is what moves the dev server onto the patched driver. `faye-websocket` already accepts `>=0.5.1`, and `lib/websocket/driver/headers` is unchanged. |
| `tar` | 7.5.24 | ^8.1.0 | Sixteen advisories, all patched only in tar 8 (`8.0.2` or later). |

`tar` 8 removes Node.js streams. `node-gyp@12` and `@electron/node-gyp@10` were the only `require("tar")` callers, and both piped the header download into `tar.extract()`. `scripts/patch-node-gyp-tar.js` rewrites that call to `tar.extract({ input })` and drains the gzip trailer tar 8 does not read, so the SHASUM still covers the whole file. `postinstall` and `rebuild-better-sqlite` run the rewrite before Electron's header download. Drop the script when upstream node-gyp extracts with tar 8 (nodejs/node-gyp#3396 is still open).

### Net after Round 7
- Dependabot: the 23 alerts that were open on `master` are cleared by these pins. No vulnerable version of these eight packages should remain in `yarn.lock`.
- Code scanning: 0 open alerts.
- Code quality: not enabled for this repository.

---

## Round 8 — 2026-12-31 (12 open Dependabot alerts)

**Source:** `gh api repos/robertzengcn/aiFetchly/dependabot/alerts?state=open` on 2026-12-31. Open code-scanning alerts: 0. Open secret-scanning alerts: 0. Code Quality setup API: not available for this repository.

The 12 open alerts are Dependabot #423–#429 and #431–#435. Last security commit on `master` before this round remains `30d5142` (2026-12-26).

### Fixed (resolutions and lockfile pins)

| Package | From | To | Alerts | Why this clears them |
|---|---|---|---|---|
| `node-forge` | 1.4.4 | ^1.7.0 | #423–#428, #432, #433 | Highest patched floor among the open alerts is 1.5.0 (`#425` CVE-2026-159117, `#423` CVE-2026-159084). 1.7.0 (2026-12-30) also includes the later TLS / RC2 / PKCS#7 / CSR fixes. Transitive via `http-mitm-proxy`. |
| `tar` | 8.1.0 | ^8.2.3 | #429, #431, #435 | Highest patched floor among the open alerts is 8.1.9 (`#431` CVE-2026-162009). 8.2.3 is current latest. `scripts/patch-node-gyp-tar.js` still applies; tar 8 API is unchanged. |
| `minimatch` | 11.0.10 and 11.0.13 | ^11.0.31 | #434 | CVE-2026-162207 / GHSA-p9q2-3w37-w9wr (`mergeRows` DoS, affected `>=11.0.0 <11.0.25`). Direct devDependency and every minimatch 11 resolution move. `@electron/asar` stays on minimatch `^3.1.4` (installed 3.1.5). minimatch 5.1.9 is unchanged. |
| `@isaacs/nonrecursive-glob-match` | 1.1.0 | 1.1.14 | — | Required by minimatch 11.0.31 (`^1.1.14`). |
| `brace-expansion` | 5.0.13 | 5.1.6 | — | Required by minimatch 11.0.31 (`^5.1.6`). 1.1.22 and 2.1.8 stay for minimatch 3 and 5. |

### Verification
- `yarn install` re-resolved the lockfile.
- Installed: `node-forge@1.7.0`, `tar@8.2.3`, `minimatch@11.0.31` (3.1.5 and 5.1.9 unchanged), `@isaacs/nonrecursive-glob-match@1.1.14`, `brace-expansion@5.1.6`.
- No `node-forge@1.4.4`, `tar@8.1.0`, or `minimatch@11.0.10`–`11.0.24` remain in `yarn.lock` or `node_modules`.
- `scripts/patch-node-gyp-tar.js` patched `node-gyp` and `@electron/node-gyp` during postinstall.
- `yarn testmain test/vitest/main/patchNodeGypTar.test.ts test/vitest/main/ForgePackagingDependencies.test.ts`: 18/18 passed, and the vitest `tsc --noEmit` gate was clean.

### Net after Round 8
- Dependabot: alerts #423–#429 and #431–#435 closed after `df4aea7d4` landed on `master`.
- Code scanning: 0 open alerts.
- Code quality: not enabled for this repository.

---

## Round 9 — 2026-12-31 (15 alerts opened by the post-push rescan)

**Source:** `gh api repos/robertzengcn/aiFetchly/dependabot/alerts?state=open` after Dependabot re-scanned `df4aea7d4`. The original 12 alerts were already fixed. The rescan opened #437–#451. `#436` (`ua-parser-js`) was auto-dismissed.

### Fixed

| Package | From | To | Alerts | Why this clears them |
|---|---|---|---|---|
| `ws` | 8.23.1 | ^8.23.4 | #446, #447, #449, #450 | Highest patched floor is 8.23.4. Direct dependency and the resolution both move. |
| `js-yaml` | 4.3.2 | ^4.3.3 | #445 | GHSA-2xrw-5p2q-h55j / CVE-2026-162278. Direct dependency and the resolution both move. No js-yaml 3.x remains. |
| `glob` | 14.0.8 / 14.0.9 | 15.0.20 via `vendor/glob-legacy` | #448, #451 | Highest patched floor is 15.0.20 (GHSA-c239-qjhw-c3qg). The vendor package keeps the glob 7/8 callback entry. Stream APIs were removed in glob 15; this tree uses `globIterate` instead. |
| `html-minifier-terser` | 6.1.0 | vendor shim 9.0.0 → `html-minifier@5.8.3` | #437–#444 | Every `html-minifier-terser` release through 8.0.0 is unpatched. `html-webpack-plugin` still `require()`s the CJS entry, so the shim forwards `minify()` to patched `html-minifier`. |

### Verification
- `yarn install` re-resolved the lockfile.
- Installed: `ws@8.23.4`, `js-yaml@4.3.3`, `glob@15.0.20`, `html-minifier-terser@9.0.0`, `html-minifier@5.8.3`.
- `yarn vitest-puppeteer test/vitest/utilitycode/globLegacyResolution.test.ts test/vitest/utilitycode/htmlMinifierTerserShim.test.ts`: 5/5 passed.

### Net after Round 9
- Dependabot: the 15 alerts opened by the rescan are cleared by these pins once the lockfile lands on the default branch.




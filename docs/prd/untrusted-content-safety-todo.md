# Untrusted Content Safety — Audit TODO

Reviewed on 2026-12-13. Branch `untrusted-content-safety`, implementation commit `231967c9676be0732ca46a61443c28e323564e9e`, base `646ebfdee0e6f64f92070b0f24e5cefcefcbf4c2` (`dev`). This covers all 25 acceptance criteria in the [PRD](./untrusted-content-safety-prd.md#6-requirements-and-acceptance-criteria) and their corresponding [technical design](./untrusted-content-safety-technical-design.md) sections. The branch's version 1.1 documents retain the supplied acceptance criteria and add a claim of Phase 1–2 delivery.

**Release assessment.** Phase 1 and 2 code is present, with release blockers in the shared scraper, scheduled action enforcement, and the shipped opt-in flow. The new E2E spec also fails before launching Electron. P1 items block sign-off. P2 items complete acceptance, presentation, or verification. Code references identify the reviewed implementation commit.

## Release blockers

### [x] P1 · U01 — Make visibility pruning work inside Chromium

**UCS-09.** The worker passes the function returned by `buildVisibilityPruneScriptSource()` directly to Puppeteer. That serialized callback references three module-scope color helpers that are absent in the browser context. Ordinary visible leaf text reaches the color check and aborts the scrape before conversion. A benign Chromium probe returned `ReferenceError: parseCssColorInPage is not defined`. The reader, website analysis, and website knowledge import use the same worker. The live predicate also skips page-owned `data-aif-hidden` and handles off-screen positioning only to the left or above. Existing tests exercise a Node-side predicate and inspect function text. [Worker :148–158, :253–263](../../src/childprocess/websiteContentScraper.ts) · [Hygiene :137–247](../../src/service/untrustedContent/UntrustedHtmlHygiene.ts) · [Tests :190–199](../../test/vitest/main/service/untrustedContent/UntrustedHtmlHygiene.test.ts)

**Done when** the serialized callback is self-contained, page-supplied markers cannot suppress checks, and a real Chromium test keeps visible content while pruning the specified hidden content. Cover camouflaged text, ordinary below-the-fold content, and fail-closed conversion. Verify a benign scrape through the reader, website analysis, and knowledge import.

### [x] P1 · U02 — Preserve typed opt-in through chat and the task editor

**UCS-15, UCS-16, UCS-25.** The dialog emits `untrustedSinkOptIn`, but `runScheduledLoopCreate` reconstructs the IPC request without it. Chat-created loops lose the consent entered in the UI. The standalone editor never offers or submits consent, and task update IPC discards the module's invalidation result. The dialog's selected-tool check can omit automatically available untrusted reads. [Dialog :359–378, :448–470](../../src/views/components/aiChatV2/ScheduledLoopToolApprovalDialog.vue) · [Chat :2968–2999, :3738–3761](../../src/views/components/aiChatV2/AiChatV2.vue) · [Editor :499–543](../../src/views/pages/schedule/widgets/ScheduleForm.vue) · [Task IPC :51–57](../../src/main-process/communication/aiMessageTask-ipc.ts) · [Scheduled policy :72–100](../../src/service/ScheduledAiToolPolicy.ts)

**Done when** both renderer entry points persist only the selected eligible sinks after a valid localized phrase. Use the effective tool policy to find sources. Changes to the eligible selection reset staged consent. An editor update that invalidates consent displays a localized notice. Cover both renderers, omission of opt-in, and invalidation.

### [x] P1 · U03 — Preserve scheduled hard checks across permission and resume

**UCS-12 through UCS-18.** The base scheduled permission branch returns before the taint gate. The taint-pause adapter drops `oneShotOnly` and the provenance preview. The continuation invokes `SkillExecutor.execute` directly with a permission override and omits scheduled-origin context, caps, and tracking. In addition, a ledger read failure is represented as high taint and can still allow a scheduled sink with opt-in. A scheduled escalation with an untrusted-origin argument reaches the escalation pause before the provenance block. [Scheduled factory :255–322](../../src/service/AIChatQueryEngineFactory.ts) · [Pause adapter :90–105](../../src/service/untrustedContent/ScheduledToolGate.ts) · [Resume :4285–4315](../../src/service/AIChatQueryEngine.ts) · [Gate :87–97, :165–200, :238–253](../../src/service/untrustedContent/UntrustedActionGateService.ts)

**Done when** all scheduled and resumed sinks recheck hard requirements with current state and run identity. Unknown ledger state requires a human decision. Provenance blocks and caps remain binding after approval, and approval spends one exact pending action. Test base and taint prompts, full access, state changes before approval, and ledger failure with stored opt-in.

### [x] P1 · U04 — Verify provenance against actual tool arguments and effects

**UCS-13, UCS-14, UCS-17.** The generic matcher omits actual email fields such as `emails` and `email_content` and never resolves recipient sets behind task, list, draft, or revision IDs. It also misses whole command and schedule-prompt values and nested browser action values. Production never calls the trusted app record registration method. A trusted domain can substitute for an exact trusted recipient. Findings should identify the actual source of each value. [Matcher :17–31, :79–174, :204–235](../../src/service/untrustedContent/ArgumentProvenanceService.ts) · [Registered schemas :2045–2076, :2238–2273, :2651, :2848](../../src/config/skillsRegistry.ts) · [Ledger :211–226](../../src/modules/AIChatTaintModule.ts)

**Done when** schema-aware adapters validate the effect about to execute, including resolved draft and batch recipients. Register trusted app records explicitly. Require exact recipient trust and attribute findings to their sources. Contract tests exercise registered schemas and both approval contexts using synthetic records.

### [x] P1 · U05 — Apply source envelopes and taint according to lineage

**UCS-10, UCS-11, UCS-12, UCS-21.** The decorator covers four flat raw fields and accepts an existing result `envelope`. Nested email and other raw payloads can remain outside nonce-delimited blocks. Primitive and error results can skip classification. All tool-result reads/searches become high taint without inheriting source lineage, while some contact and maps results are low even if they contain unvalidated free text. The normalizer also misses some generated delimiter names. [Envelope :79–125](../../src/service/untrustedContent/UntrustedContentEnvelope.ts) · [Recorder :25–59](../../src/service/untrustedContent/UntrustedResultRecorder.ts) · [Taxonomy :14–33, :155–175](../../src/config/untrustedToolPolicy.ts) · [Normalizer :14–15](../../src/service/untrustedContent/UntrustedTextNormalizer.ts)

**Done when** host code owns trust and nonce metadata, source adapters wrap raw nested text before model delivery, and retrieval preserves origin and trust. Trusted results stay trusted. Reserve low taint for validated or typed results. Cover mail, attachment, MCP, managed browser, contact, and stored results at real model-delivery boundaries.

### [x] P1 · U06 — Enforce opt-in against current scheduled consent

**UCS-15, UCS-16.** PRD §6 and §9 require opt-in for unattended sinks after any taint. Design §12.3 allows clean low-taint calls to proceed to the cap check, which runtime follows. The runner also verifies the hash against the run-start snapshot, so prompt or tool edits cannot revoke consent during that run. The stored binding emphasizes explicitly selected tools and can miss the full effective source set. [Gate :219–257](../../src/service/untrustedContent/UntrustedActionGateService.ts) · [Runner :570–576, :1882–1899](../../src/service/ScheduledAiMessageRunner.ts) · [Factory :328–348](../../src/service/AIChatQueryEngineFactory.ts) · [Binding :23–41, :89–108](../../src/service/untrustedContent/ScheduledLoopOptInService.ts)

**Done when** Product and Engineering reconcile §12.3 with the PRD. Use the PRD's explicit opt-in rule as the acceptance baseline until resolved. Validate the latest persisted prompt and effective scope when executing a sink. Test that in-flight edits revoke consent and all four strict AI mutation tools can neither set nor preserve it.

### [x] P1 · U07 — Ground typed output and apply redaction consistently

**UCS-03, UCS-04, UCS-05, UCS-21.** Grounding uses substring matching and case-folds entire URLs, including case-sensitive paths and query values. The reader drops anchor metadata during the final merge validation. A copied answer can be blanked before the imperative scan and never set the injection signal. The scanner misses some role markers and instruction forms described in the PRD. [Validator :40–47, :136–243](../../src/service/untrustedContent/WebExtractionValidator.ts) · [Merge :459–479](../../src/service/untrustedContent/UntrustedWebReaderService.ts)

**Done when** validation uses exact normalized typed sets from the sanitized scrape and its links. Preserve semantically significant URL components. Each imperative, role-marker, or substantial verbatim-copy rejection sets the defined signal and counts the appropriate field. Cover bounded benign facts, near matches, and redacted answers and facts.

### [x] P1 · U08 — Verify URL provenance before fetching

**UCS-19.** The post-taint URL guard runs for `read_url_content` and proceeds if the ledger check fails. Website analysis uses the shared scraper's DNS/SSRF validation, but it lacks the designated conversation provenance check. The recorder treats text-derived URLs in arbitrary untrusted tool output as discovered links and does not reliably collect the full sanitized anchor set. The guard also folds path/query case and omits some specified parameter and fragment checks. [Executor :1287–1318](../../src/service/ToolExecutor.ts) · [Website analysis :244–273](../../src/service/WebsiteAnalysisService.ts) · [Recorder :47–58](../../src/service/untrustedContent/UntrustedResultRecorder.ts) · [Guard :93–142, :169–243](../../src/service/untrustedContent/UntrustedUrlGuard.ts)

**Done when** designated entry points share the pre-fetch decision and require known provenance to proceed after taint. Ground navigation in user/loop input, registered search results, or sanitized page anchors. Verify exact URL components, query/fragment limits, documented user exceptions, redirect policy, and the five-new-host budget including across a permission continuation. Use an isolated fixture.

### [x] P1 · U09 — Finish the safety digest and circuit-breaker lifecycle

**UCS-17, UCS-18, UCS-25.** Chat-loop finalization persists safety data. The standalone scheduled AI path creates a factory but does not carry its tracker through finalization. Chat counts the last 24 hours without a persistent manual-resume reset, so historical flags can immediately re-trip it. The loop view omits the reason, the notification is hard-coded English, and the renderer lacks the dedicated **Review runs** and **Resume** notice. [Runner :845–863, :1469–1472, :1727–1734, :1934–2010](../../src/service/ScheduledAiMessageRunner.ts) · [Loop module :331–345, :525–557](../../src/modules/AIChatScheduledLoopModule.ts) · [Run model :56](../../src/model/AiMessageTaskRun.model.ts)

**Done when** both scheduled paths persist one digest per run, the third flagged run in the window pauses and publishes localized state, and only a user resume resets the window. Test successful and interrupted finalization, mixed flagged and clean runs, the 24-hour boundary, and fresh trips after resume.

### [x] P1 · U10 — Fix the failing E2E spec and cover the release gate

**UCS-01, UCS-09, UCS-12 through UCS-19, UCS-25.** With the local OpenSSL config set, Playwright reaches the new spec. Its `beforeAll` calls `createTemporaryRoot()` without required `workerIndex` and `testId`, causing a `TypeError` before Electron launches. Three cases never run. The intended spec invokes IPC directly and cannot detect the dropped renderer consent or exercise actual scheduled actions. The fixture suite isolates validators and provenance helpers, with follow-up checks on a subset. It does not implement design §16.3's live-scraper and no-unapproved-execution gate. [E2E :17–21, :44–67, :112–126](../../test/e2e/specs/untrusted-content-scheduled-loop.spec.ts) · [Fixture :75–78, :101–115](../../test/e2e/fixtures/temporaryState.ts) · [Unit fixtures :90–169](../../test/vitest/main/service/untrustedContent/adversarialFixtures.test.ts)

**Done when** CI runs the repaired spec with the supported root and teardown fixtures. Exercise renderer opt-in and the scheduled dispatcher in the same isolated test flow. Assert that required approvals control execution, provenance and caps remain in force, digest and breaker behavior persist, and raw page text stays out of the default agent request. Use mock effects for email and writes.

### [x] P1 · U23 — Apply sink and source classification after tool-name resolution

**UCS-10, UCS-11, UCS-12, UCS-17.** The subagent policy checks the model-facing tool name against the sink set before the compatibility adapter translates that name. Canonical sink names are blocked, while the same operation exposed under a permitted compatibility alias can reach dispatch. The general subagent policy expressly allows declared plugin coding tools, so its separate name filter does not establish equivalent safety enforcement. Subagent execution also lacks the shared source recorder at its model boundary. [Subagent dispatch :94–131, :368–419, :464–470](../../src/service/AgentRuntime.ts) · [Agent policy :83–112](../../src/service/AgentToolPolicyService.ts) · [Compatibility mapping :120–176, :263–289](../../src/service/pluginCompat/claudeAgentTools.ts)

**Done when** native and compatibility tools receive the same classification and decision at the resolved execution boundary. Record external source lineage before subagent context and preserve it when results are returned to the parent. Test canonical and translated calls using a spy for side effects, including any compatibility invocation that expands to multiple calls.

## Remaining implementation and UX

### [x] P2 · U11 — Align reader entry points and finish contact mode

**UCS-01, UCS-07.** The primary skills registry advertises purpose and modes and Claude compatibility maps the purpose. The secondary tool configuration still describes returning markdown and lacks the new schema. The executor routes only explicit `contacts` to deterministic extraction, and the contact result supplies title and headings but no description. Legacy defaulted purpose has no dedicated telemetry. [Secondary catalog :178–195](../../src/config/aiTools.config.ts) · [Registry :830–868](../../src/config/skillsRegistry.ts) · [Executor :1435–1506](../../src/service/ToolExecutor.ts) · [Contacts :15–23, :173–195](../../src/service/untrustedContent/DeterministicContactExtractor.ts)

**Done when** the catalogs agree, contact intent and explicit contacts both use no model, and results contain the requested title, description, and bounded fields. Legacy omitted purpose gets the documented default and a safe counter. Test using the registered tool and a provider spy.

### [x] P2 · U12 — Bound extraction work and reuse scrapes across tool calls

**UCS-02, UCS-03, UCS-06, UCS-22, UCS-23.** The executor constructs a fresh reader for each call, so its instance caches do not support repeat tool calls. Heading splitting runs even for short pages and the remaining chunk-size logic does not reliably bound one oversized paragraph. The reader repairs null outcomes even on transport failures, can repair multiple chunks, sends the page chunk again, and leaves normal fallback on for repair. The merge takes the first found answer, and the executor does not pass the active normal model to the reader. [Executor :1438, :1493–1506](../../src/service/ToolExecutor.ts) · [Reader :185–250, :363–439, :459–479, :547–589](../../src/service/untrustedContent/UntrustedWebReaderService.ts)

**Done when** one extraction serves a typical headed page. Long pages use at most three truly token-bounded chunks. The documented single schema repair uses the invalid response and schema feedback without re-sending the page or reopening fallback. Merge by confidence and deduplicate as designed. Show ten-minute reuse through real tool calls, with conversation-scoped viewer references and request-shape tests for disabled, direct normal, hosted small, cooldown, and fallback routes.

### [x] P2 · U13 — Make raw viewer availability accurate

**UCS-06, UCS-08.** Viewer-only storage and model read/search rejection exist. The direct raw route omits a viewer capture ID. Other paths swallow capture failures, and an extraction failure can advertise `raw_available: true` with no successful scrape or resulting viewer handle. [Executor :1344–1380, :1416–1433](../../src/service/ToolExecutor.ts) · [Reader :255–298, :630–637](../../src/service/untrustedContent/UntrustedWebReaderService.ts) · [Retrieval :296, :425](../../src/service/toolResult/ToolResultRetrievalService.ts)

**Done when** each completed scrape can produce a renderer-only handle in raw, contacts, and extract modes, including model extraction failure. The response accurately reports scrape/storage availability, and viewer reads never append raw text to model context.

### [x] P2 · U14 — Complete the ledger lifecycle and restoration

**UCS-11, UCS-12, UCS-17.** Single-conversation deletion attempts ledger and audit cleanup. Bulk history deletion does not, and the migration supplies no cascade. Duplication copies content and tool metadata without restoring its ledger. A DB write failure retains taint only in process memory, so restart can lose taint for history that contains external content. [History :596–662](../../src/modules/AIChatV2Module.ts) · [Duplication :811–837](../../src/modules/AIChatConversationModule.ts) · [Ledger write :292–315](../../src/modules/AIChatTaintModule.ts) · [Migration :40–78](../../src/migrations/1788560000000-0006-untrusted-content-safety.ts)

**Done when** every deletion path removes durable ledger, audit, and cached state. Duplication, legacy-history upgrade, and restoration after ledger write failure rebuild appropriate taint or fail closed before any sink. Verify on actual persistence and restart boundaries.

### [x] P2 · U15 — Bind the one-shot approval card to the whole request

**UCS-12, UCS-14, UCS-17, UCS-25.** The preview contains source hosts and detected values but omits the complete sanitized argument set. Full arguments live in a separate expandable tool row, absent on pinned approvals. The auxiliary registry is keyed by conversation and tool name, expires after five minutes, and does not track denial or cancellation. Its lifetime can diverge from the actual pending request. [Preview :108–127](../../src/service/untrustedContent/UntrustedActionGateService.ts) · [Registry :8–46](../../src/service/untrustedContent/UntrustedOneShotRegistry.ts) · [Grant IPC :68–80](../../src/main-process/communication/skills-ipc.ts) · [Inline :67–99](../../src/views/components/aiChatV2/AiChatV2Message.vue) · [Pinned :272–287](../../src/views/components/aiChatV2/AiChatV2.vue)

**Done when** every approval surface displays the request's full sanitized arguments, per-value highlights and sources, and only **Allow this once** and **Deny**. Main-process protection follows the exact pending tool call through approval, denial, timeout, cancellation, and recovery.

### [x] P2 · U16 — Count protected effects and audit their outcomes

**UCS-17, UCS-18, UCS-24.** The scheduled cap counts an entire supported email batch as one and the tracker increments on failed tool results as well. The factory passes the task ID where the audit expects a run ID. The interactive gate records the prompt, with no corresponding terminal allow, deny or execution action. Scheduled resume and URL guard outcomes need consistent tracking. [Gate :64–72, :120–137](../../src/service/untrustedContent/ScheduledToolGate.ts) · [Factory :283–322](../../src/service/AIChatQueryEngineFactory.ts) · [Interactive audit :129–162, :182–213](../../src/service/untrustedContent/UntrustedActionGateService.ts) · [Continuation :4285–4324](../../src/service/AIChatQueryEngine.ts)

**Done when** batch effects reserve actual allowed capacity before dispatch and denied, blocked, failed, paused, and executed calls are accounted for correctly, including continuations. Audit events use real run and call IDs, source hosts, lifecycle outcomes, and no sensitive values.

### [x] P2 · U17 — Finish conversation safety and progress UI

**UCS-08, UCS-18, UCS-21, UCS-25.** A warning badge, viewer button, and summary footer exist. The high-taint notice is attached to tool-result messages instead of a dismissible conversation header or composer. Fetching can emit twice, and reader progress uses hard-coded English. The summary exposes aggregate counts, while the workflow also requires a way to inspect which actions ran or were blocked and why. [Message :127–140, :1187–1229](../../src/views/components/aiChatV2/AiChatV2Message.vue) · [Executor :1400–1408, :1493–1506](../../src/service/ToolExecutor.ts) · [Locales](../../src/views/lang/)

**Done when** a loaded or restarted high-taint chat displays a localized dismissible notice, progress emits each phase once using translations, and the summary supplies usable run details. Cover the production shell and history in component tests and keep all six languages in sync.

### [x] P2 · U18 — Verify artifact preview network isolation

**UCS-20.** Chat uses plain interpolation and artifact preview sets `sandbox=""` and a restrictive CSP. Tests assert markup and the policy string, which leaves actual frame navigation and resource isolation unverified. The PRD mentions optional user permission for network access, while the design documents the strict default and gives no consent flow. [Iframe :64–76, :108–114](../../src/views/components/aiArtifacts/AiArtifactWorkspace.vue) · [CSP :8–12](../../src/service/untrustedContent/wrapArtifactSrcdocWithCsp.ts) · [Component tests](../../test/vitest/main/components/AiArtifactWorkspace.test.ts)

**Done when** Electron-level coverage shows the default preview makes zero outbound requests for resources and navigations and assistant text does not create remote images. Record a release decision on the optional permission mode and require scoped, explicit user consent if included.

### [x] P2 · U19 — Complete privacy-preserving telemetry

**UCS-24.** The reader's completion event is success-only and lacks §14.1 fields including elapsed time, token totals, and hygiene counts. Error logging can include full URLs and unsanitized provider exceptions, and worker startup logs the complete URL. Decision telemetry lacks consistent run identity, explicit reasons and final outcomes. [Reader :494–509, :567–626](../../src/service/untrustedContent/UntrustedWebReaderService.ts) · [Worker :345–348](../../src/childprocess/websiteContentScraper.ts) · [Gate :129–162](../../src/service/untrustedContent/UntrustedActionGateService.ts)

**Done when** success, fallback, failure, cache hit, blocked URLs and gate outcomes emit the specified safe fields with stable reason codes. Assert log privacy with synthetic inputs and keep full URLs with queries, provider error bodies, page text, and extracted personal data out of logs.

## Release evidence and Phase 3

### [ ] P2 · U20 — Collect local and hosted release evidence

**PRD §9, UCS-02, UCS-22 through UCS-25, design §16.3.** The default routing flag and fallback exist. The audit had no production small-route readiness or pilot evidence. No offline evaluation covering the documented fixtures and 100 benign labelled pages was found. The unchanged Windows Mocha wrapper exits during setup with `spawnSync npm.cmd EINVAL`. [Routing tests :19–56, :131–186](../../test/vitest/main/service/untrustedContent/AIChatLightweightRouting.test.ts) · [Mocha launcher :8–16, :30–36](../../scripts/run-module-tests.js) · [Operations](../small-model-routing-operations.md)

**Done when** release records hosted small-route readiness and fallback status in release notes as applicable, Mocha and scheduled E2E pass in a supported environment, and the offline evaluation and pilot publish adequacy (≥85%), raw fallback (≤15%), median hosted-small added latency (≤3s), extraction failure (≤3%), benign false positives (≤5%), and median taint prompts per interactive conversation (≤1).

### [ ] Phase 3 · U21 — Extend quarantine to additional sources

**PRD §4, design §15.3 item 11.** Extend coverage to website analysis variants, contact extraction, email triage, and website knowledge import. Website import uses the shared scraper today without the designed import-time signal. [Analysis :244–255](../../src/service/WebsiteAnalysisService.ts) · [Knowledge import :418](../../src/service/WebsiteKnowledgeImportService.ts)

**Done when** each source produces validated model-bound output with provenance and warnings, and knowledge import persists and propagates the import-time flag. Keep the existing managed-browser availability rules.

### [ ] Phase 3 · U22 — Decide whether to downgrade taint after compaction

**PRD §4 and §10, design §15.3 item 12.** The ledger preserves maximum taint. The design calls downgrade optional and the active-context provenance needed to support it is absent. [Ledger :228–244](../../src/modules/AIChatTaintModule.ts)

**Done when** the team records a Phase 3 decision. If enabled, downgrade only with evidence that tainted sources and facts are absent from active context and summaries. Cover compaction, restart, and later retrieval. Ambiguous lineage retains the existing taint.

## PRD coverage by requirement

| Requirement | Status at reviewed commit | Evidence or open work |
| --- | --- | --- |
| UCS-01 | Partial | Default extraction and primary schema exist. Secondary schema and live model-request isolation evidence remain. U10, U11 |
| UCS-02 | Implemented in inspected transport | The isolated request type, hosted-small request, and normal fallback omit tool and image fields. Expand route coverage in U12 and U20. |
| UCS-03 | Partial | Bounded schema exists. Repair, merge, and free-text gaps remain. U07, U12 |
| UCS-04 | Partial | Grounding exists with incorrect matching semantics. U07 |
| UCS-05 | Partial | Redaction exists with missing signals and classifier coverage. U07 |
| UCS-06 | Partial | Extraction has no automatic raw fallback. Repair and availability need work. U12, U13 |
| UCS-07 | Partial | Explicit deterministic mode exists. Purpose routing and description are missing. U11 |
| UCS-08 | Partial | Raw raises taint and model viewer-only retrieval is blocked. Viewer capture and availability have gaps. U13, U17 |
| UCS-09 | Bug | Serialized live-DOM callback is incomplete. U01 |
| UCS-10 | Partial | Shared envelope and static rule exist. Raw and retrieval lineage coverage is incomplete. U05, U23 |
| UCS-11 | Partial | Normal writes persist. Cleanup, copy, restoration, and provenance remain. U05, U14, U23 |
| UCS-12 | Partial | Interactive override exists. Pending approval and alternate execution paths are incomplete. U03, U05, U15, U23 |
| UCS-13 | Bug | Actual sink arguments and resolved records are incompletely checked. U03, U04 |
| UCS-14 | Partial | Highlights and hosts exist. Full arguments and scheduled cards remain. U03, U04, U15 |
| UCS-15 | Bug and specification conflict | The chat discards submitted consent and low-taint rules disagree. U02, U03, U06 |
| UCS-16 | Partial | Strict AI schemas and binding exist. Binding can go stale mid-run and the task UI is incomplete. U02, U06 |
| UCS-17 | Bug | Guardrails exist with gaps on resume and in effect counts and audit. U03, U04, U16, U23 |
| UCS-18 | Partial | Chat persists a basic digest and can pause. Standalone finalization, reset, and user actions remain. U09, U16, U17 |
| UCS-19 | Bug | Guard exists with missing entry-point coverage and unreliable provenance. U08 |
| UCS-20 | Partial verification | Plain text and sandbox/CSP exist. Network isolation and the optional authorization decision remain. U18 |
| UCS-21 | Partial | Warning UI exists. Some redactions do not signal and source metadata coverage varies. U05, U07, U17 |
| UCS-22 | Implemented locally | Default and kill switch are covered. Active normal-model forwarding, full route coverage, and production readiness remain. U12, U20 |
| UCS-23 | Partial and unverified | Cache and selection helpers exist. Effective cache reuse, bounded work, and hosted latency remain. U12, U20 |
| UCS-24 | Partial | Dedicated events exist. Error coverage, field completeness, and privacy remain. U16, U19 |
| UCS-25 | Partial | Six locales and component coverage exist. UX gaps and a failing E2E block acceptance. U02, U09, U10, U15, U17 |

## Verification at the reviewed commit

| Check | Result |
| --- | --- |
| `git diff --check dev...HEAD` | Passed. |
| `yarn typecheck` | Passed. The root TypeScript configuration excludes `test/e2e`. |
| `yarn vitest --config vitest.service.config.mjs run test/vitest/main/service/untrustedContent --maxWorkers 4` | 23 files, 258 tests passed. |
| `yarn vitest --config vite.main.config.mjs run test/vitest/main/EmailReceiveAiTools.test.ts test/vitest/main/AIChatToolApprovalModule.test.ts test/vitest/main/ScheduledAiToolPolicy.test.ts --maxWorkers 2` | 3 files, 93 tests passed. |
| `yarn test:components --maxWorkers 4` | 208 files, 1,828 tests passed. |
| `yarn test:e2e test/e2e/specs/untrusted-content-scheduled-loop.spec.ts` | Source build completed. The shared login fixture initially failed at OpenSSL setup. Retrying with a process-local `OPENSSL_CONF` reached Playwright. One test failed in `beforeAll` with `Cannot read properties of undefined (reading 'workerIndex')` and three did not run. |
| `yarn test` | Windows wrapper failed before Mocha with `spawnSync npm.cmd EINVAL` during native-module setup. |
| Benign Chromium probe of the existing live-DOM callback | Failed with `ReferenceError: parseCssColorInPage is not defined` on ordinary visible text. |
| Hosted route and pilot | Unverified. The audit used local source and mock tests. |

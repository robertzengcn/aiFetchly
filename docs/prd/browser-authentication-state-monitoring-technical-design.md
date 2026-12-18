# Browser authentication state monitoring and automatic workflow resume — technical design

| Item | Value |
| --- | --- |
| Status | Proposed implementation contract, version 1.0, 2026-12-18 |
| Baseline | Desktop `9b3606335` |
| Product contract | [PRD and acceptance cases](browser-authentication-state-monitoring-prd.md) |
| Related designs | [Decision runner](browser-decision-acceleration-technical-design.md), [Managed browser](puppeteer-managed-social-browser-technical-design.md), [Vision](browser-vision-assist-technical-design.md) |

## 1. Architecture and invariants

The worker observes a bounded set of browser facts. The main process owns the evidence history, authorization, deadlines, continuation and journal. The renderer displays safe state and accepts user controls. The model learns about a transition through the result of its pending tool call or the next runner observation. It never needs a polling prompt.

No component needs the platform's API, a list of supported sites, custom login selectors, network response bodies or access to a challenge service. All algorithms below apply to authorized browser surfaces. Existing adapters may contribute evidence within the same policy. They cannot relax a denial.

1. **Three distinct questions.** Is the target authenticated? Is this step free of a blocking check? Does automation have authority to continue? Keep the answers separate.
2. **One writer.** One task owns each managed session. A pending observation may wake that owner once. It cannot grant an action capability.
3. **Fresh authority.** An event schedules a new read. Only a fresh assessment and the normal validation, approvals and journal may permit input.
4. **No automatic replay.** At most one continuation claim per wait generation. External side effects cannot be made exactly-once by a local database. Unknown outcomes require reconciliation.
5. **Explicit user control.** While a human owns the browser, suspend content observation and all automated input. Only the user's release permits a fresh check. Stop dominates release.
6. **Bounded effort.** No inference loop while waiting. An unsupported page is a reportable outcome. Private material remains in the existing credential and browser boundary.

### 1.1 Baseline and integration points

Paths below are relative to `src/`. New services are proposals.

| Existing code | Behavior at baseline | Required change |
| --- | --- | --- |
| `childprocess/managed-browser/WorkerSession.ts`, `ManagedBrowserRuntime.ts` in the same folder | Top-frame navigation resets references. Control and challenge states restrict commands. Popups are closed. | Invalidate evidence on navigation. Attach a read-only monitor only in permitted states. Preserve popup and origin policy. |
| `childprocess/managed-browser/adapters/GenericSignInAdapter.ts`, `PublicBrowserAdapter.ts` | Generic success uses absence of negative signals. Public readiness can be represented as adapter success. | Replace generic absence-based proof. Treat public readiness as readiness only. Keep an unbound public account distinct from page authentication. |
| `childprocess/managed-browser/LoginFormFiller.ts`, `ChallengeDetector.ts` | Verification preflight depends on a visible password. Identifier-only handling can submit a form. | Assess email-only forms too. Gate submission on live readiness, validation and effect state. Never force-submit a disabled form. |
| `modules/ManagedBrowserModule.ts` | `observe` can set authenticated on leaving a login wall. False challenge dismissal and manual verification also write session flags. | Route every authentication write, including restored sessions, through a single evidence reducer. A cleared challenge is not sign-in proof. |
| `service/ManagedBrowserAiToolService.ts`, `service/browserLogin/loginWall.ts` | Model observation includes `login_wall`. Some recovery paths infer already signed in from form absence. | Add a shared assessment to observe/status. Remove unsupported success messages and use typed next actions. |
| `service/browserDecision/BrowserTaskRunner.ts` | In-run repeated-action guard, journal, control generation and deadlines | Add pre-decision gate, local wait, post-return revalidation, and a cross-tool progress guard. |
| `config/skillsRegistry.ts`, `service/ToolTimeoutPolicy.ts` | Standalone handoff runs in the 90 s network class. Execute-task and sign-in use asynchronous jobs. | Move handoff and new waits to managed async execution. Preserve ceilings for ordinary network calls. |
| `service/browserAgents/HandoffCoordinator.ts`, `AgentTaskControlService.ts`, `service/ToolJobRegistry.ts` | User intervention, resume generation, wait accounting and job cancellation already exist. | Reuse them. A resolved handoff triggers reassessment, never unconditional execution. |
| `service/agentTools/runBrowserTasksTool.ts` | Whole-lane concurrency and provider slots wrap a run. | Split the runnable portion from a parked continuation. Release both execution limits while preserving account isolation. |
| `modules/BrowserTaskModule.ts`, `model/BrowserTask.model.ts`, `entity/BrowserTask.entity.ts` | Cursor, last intent/outcome, partial checkpoint, startup interruption | Preserve existing fields. Add versioned wait ownership and durable effect history. Serialize cursor writes. |

### 1.2 Example sequence

```mermaid
sequenceDiagram
    participant L as Chat or runner
    participant M as Main coordinator
    participant D as Task module
    participant W as Browser worker
    participant U as User
    L->>M: Wait for form readiness or blocker
    M->>D: Persist wait generation and cursor
    M->>W: Subscribe and sample current page
    W-->>M: Verification pending
    Note over M,W: Local observation only
    alt Background check completes
        W-->>M: Enabled control, stable page
    else Interactive step confirmed
        M->>W: Suspend monitor and invalidate refs
        M-->>U: Request control once
        U->>M: Return control
        M->>W: Reobserve with new generation
        W-->>M: Current form or signed-in destination
    end
    M->>D: Claim continuation if still live
    M->>W: Fresh read after scheduling
    W-->>M: Current facts and revision
    M-->>L: One result or next internal observation
    Note over L,M: Validate next action, permission and effect journal
```

## 2. State, scope and evidence

### 2.1 Data contracts

Add shared types to `entityTypes/managedBrowserTypes.ts` and strict runtime validators at every boundary. Use the exact PRD §4 enum values. The session lifecycle, task phase and assessment are orthogonal. Do not overload `ready`, `handoff` or the legacy authentication boolean.

| Field | Type and contract |
| --- | --- |
| `scope` | Main-only tuple of profile, conversation, owner task, session instance, controlled target, trusted relying site, expected account and authorization revision. Derive from admission and site policy. Never take authority from page text or model arguments. |
| `generation` | Main-issued increasing integer per subscription. Reset ownership with a new random session instance after worker replacement. Explicit control change fences old producers. |
| `documentEpoch`, `pageRevision`, `seq` | Worker monotonic document epoch, existing reference revision, and event sequence within generation. A fresh observation can change revision without semantic progress. |
| `stateVersion` | Main monotonic version per session instance. Increment on semantic assessment changes or invalidation. Retain the last current snapshot only. |
| `authentication`, `verification`, `identity` | Independent closed enums from the PRD. Bind the first and third to the target site. A provider page cannot satisfy them. |
| `form` | `none / password / identifier / email_link / otp / registration / external / ambiguous`. Store only the category and validity or readiness flags. |
| `barrier` | `none / form_pending / input_invalid / email / otp / interaction / site_error / identity / access_denied / uncertain / effect_unknown`. Applies to the pending step. |
| `reason`, `evidence` | Stable allowlisted reason and at most eight unique evidence codes. Include positive and contradictory facts. Never include a field value. |
| `next` | `observe / wait / sign_in / check_access / return_control / request_user / reconcile / continue / stop`. Advisory and filtered by main policy. |
| `observedAt`, `fresh` | Host receipt time for display. Derive freshness from a monotonic clock plus scope and revision. Never trust a page-provided timestamp. |

For backward compatibility, project `authenticated=true` only for currently verified bound sessions, `false` on demonstrated sign-out or expiry, otherwise `null`. Public sessions retain the existing null identity contract. Their page assessment may report authenticated with identity unbound. Consumers that need signed-in access must use the richer assessment. Prompt wording must distinguish “no visible login form” from “signed in”.

### 2.2 Facts and decision rules

Create `childprocess/managed-browser/AuthenticationSignalCollector.ts` and `VerificationSignalCollector.ts`. Work from the live controlled page, visible enabled elements, associated labels, accessible names, form ownership, validation state and semantic landmarks. Compare the current snapshot with the last known stable step. Only examine permitted frames. Never traverse a cross-origin challenge frame or read credential, OTP, storage or challenge-response values. Cookie changes are unnecessary. If an existing safe session-change event is available, use it only to invalidate evidence.

Create a pure `service/browserLogin/AuthenticationAssessmentService.ts`. The table is ordered. First invalidate on scope mismatch, stale samples, disallowed sites and navigation. Evaluate verification independently, then resolve authentication and identity. Contradictions block continuation.

| Observed evidence | Assessment and action |
| --- | --- |
| Empty, loading, unreadable page, external provider or untrusted origin | Target state unknown or login in progress. Wait for authorized return within deadline. Do not infer success from provider identity. |
| Visible invalid-credential error tied to a sign-in attempt | Login failed. Do not resubmit. An unrelated page error has no authentication meaning. |
| OTP request, email confirmation instruction or pending external redirect | OTP required, email confirmation required or login in progress. Distinguish a request to check email from evidence that the final login succeeded. |
| Visible active sign-in form or blocking sign-in redirect | Unauthenticated before sign-in. Session expired if the same target was previously verified and now demands sign-in. A stray sign-in link has lower weight. |
| Matched private account context plus a session-specific sign-out or switch-account control in its account menu | Positive target-site evidence, subject to stability and contradiction checks. A public profile or article mentioning sign-out does not qualify. |
| Previously gated, private workspace now accessible with an independent signed-in user control | Positive evidence. Establish prior gating from this run or a fresh authorized read-only access check. A public editor preview is insufficient. |
| Account context visible but identity differs | Identity mismatch regardless of authentication. Refuse account-bound writes. |
| No positive pair or contradictory credible signals | Unknown. Allow one safe read-only account or access check if authorized, otherwise request review. |

Recognize account controls using structure and associated accessible labels across supported languages. Require independent signals from distinct controls or an access transition and a control. Two names for the same icon count once. Never infer identity from an author's name, page title, selected saved account alone or a masked ambiguous label. Compare a live account identifier with the authorized expectation inside a trusted local boundary. Expose only match status. If matching requires sensitive content outside that boundary, leave identity unverified and use existing account confirmation UI. A user may confirm which account is visible for this session and target only. They cannot waive contradictory evidence, authentication or write approval. Invalidate confirmation on account change, sign-out or scope change.

**Verification classification.** A passive script, hidden input or badge alone is neutral. A visibly processing check associated with the form supports pending. A disabled button alone produces `form_pending` or `input_invalid`, with verification unknown. A confirmed interactive prompt uses the existing challenge and visual confirmation policy. Inconclusive evidence stays uncertain. A visible site error yields failed. A previously observed pending check followed by a stable positive completion signal yields completed. A form becoming valid and enabled can independently satisfy `form_ready` when no blocking evidence remains. This never grants authentication. No code interacts with a security widget, manufactures events to defeat validation, or applies tokens.

Require two consistent positive samples at least 300 ms apart in the same document. Denials, account changes, navigation and user control invalidate immediately. A two-second freshness budget is proposed for a continuation decision. Always re-read before dispatching a protected mutation, even within that interval. Offline, permission-denied and missing-content states cannot silently turn into login prompts.

## 3. Event collection and worker protocol

Add `childprocess/managed-browser/BrowserStateMonitor.ts` inside the existing worker. No new worker, database or provider calls. Attach only for an active login step, authorized wait or required assessment. Idle sessions use an on-demand sample.

1. Main creates an immutable scope and generation, registers the listener and cancellation handler, saves the wait cursor and requests subscription. Cancellation before acknowledgment fences the response.
2. Install top-frame navigation, document lifecycle and relevant DOM mutation listeners **before** the initial sample. Use an isolated browser context for observation where available. Treat page-exposed events as untrusted hints. Recollect bounded facts independently. Do not expose a privileged callback to the page.
3. On top-frame navigation invalidate old facts and references synchronously, advance document epoch, detach the old observer and reattach after the allowed document is available. Cover history changes, hash routing, back/forward restore, modal replacement, visibility, form errors and disabled-state changes. Do not follow a new popup or unrelated tab.
4. Debounce relevant mutations for 150 ms with a 500 ms maximum coalescing interval. Use a single-flight sample plus a dirty bit and one trailing refresh. While waiting, add a one-second fallback probe for missed events, slowing to five seconds during long email waits. Exclude AiFetchly's own observation stamps and irrelevant churn. Enforce existing observation limits and report incomplete evidence.
5. Publish only semantic differences, initial state and explicit fresh read replies. Locally schedule the stability confirmation even if the DOM is quiet. Do not increment the progress budget for local sampling.
6. Detach handlers, timers and pending snapshots on release, terminal state, page close, navigation replacement, revocation, worker loss and shutdown. During takeover keep only existing lifecycle and health signals. No page text, DOM sampling or screenshots.

### 3.1 Proposed strict messages

Extend `schemas/worker/managedBrowser.ts`, the worker command dispatcher and `ManagedBrowserRuntime.assertCommandAllowed`. Preserve existing envelopes and request correlation. Cap the new payload at 4 KiB in addition to global limits. No free-form script, URL, selector or user-supplied predicate crosses this channel.

| Message | Payload beyond existing envelope | Handling |
| --- | --- | --- |
| `START_AUTH_MONITOR` | Instance, generation, permitted observation mode, remaining duration | Only when automation owns a readable page. Idempotent for the same generation. Return initial sample or typed unavailable. |
| `READ_AUTH_FACTS` | Instance, generation, request ID | Explicit fresh sample for the active owner. Acknowledge even if unchanged. |
| `AUTH_FACTS_CHANGED` | Instance, generation, epoch, revision, sequence, allowed fact enum set, stable flag and completeness | Main checks worker binding, current trusted origin, epoch, sequence and scope before reducing. No authority from the payload alone. |
| `STOP_AUTH_MONITOR` | Instance and generation | Idempotent cleanup in every lifecycle state. A stale stop cannot detach a newer subscription. |

For `challenge_detected` and `challenge_resolving`, retain the existing restricted challenge assessment path. Do not unlock ordinary reads or actions. The main coordinator listens for the authorized verdict or status change, then restarts ordinary observation only on a readable state. A passive pending check on a normal form stays in the read-only wait path. Unsupported worker version disables automatic continuation and surfaces an explicit diagnostic. Ignore duplicate or stale events. On a sequence gap force a fresh snapshot before a claim.

## 4. How the LLM receives the change

### 4.1 Tool and internal wait

Register `browser_wait_for_state` in `config/skillsRegistry.ts` with `async: true`, `resolveAsync` true and timeout class `async`. Route through `ManagedBrowserAiToolService` and the existing job registry. Use the same execution model for standalone `browser_request_handoff`. Verify every dispatch path, including sub-agents, propagates job ID, owner, abort signal and user-wait state. Merely changing the timeout class cannot provide cancellation or wait accounting.

Proposed model request for an email form:

```json
{
  "session_id": "mb_example",
  "until": ["form_ready", "email_confirmation_required", "authenticated"],
  "timeout_ms": 20000
}
```

- Strict schema. Require an owned session and 1–8 distinct targets from the authentication enum excluding unknown, plus `form_ready`, `verification_completed` and `verification_required`. Reject unsupported or extra fields. No resume token, arbitrary condition, account, task ID, site or control command from the model.
- Default 20,000 ms, allowable 1,000–30,000 ms. Clamp to remaining step and task active budgets. This is a local site wait. A human wait is a separate host-managed intervention with a separate absolute expiry. A requested state already satisfied by fresh evidence returns immediately.
- Explicit login failure, invalid input, confirmed interaction, identity mismatch, access denial, unknown effect, stop, expiry and session loss break the wait regardless of targets. Stop and authorization failure take precedence over a simultaneous match.
- In direct chat, resolve the original pending tool call once. A blocker returns a typed result and next permitted action. If an existing intervention owns the task, join that intervention through its coordinator. Do not start a parallel call. In a runner, await the same service internally and proceed to a fresh observation or intervention without a nested model tool or job.
- Register the tool in discovery, browser-agent allowlists and prompt text. A runner-owned session denies competing direct waits and mutations. Status reads attach to the latest snapshot. One pending owner per session. A duplicate delivery with the same tool call ID joins its existing job.

Example compact result after the website enables email submission:

```json
{
  "status": "matched",
  "matched": "form_ready",
  "previous": "login_in_progress",
  "assessment": {
    "state_version": 14,
    "page_revision": 32,
    "site": "example.test",
    "authentication": "login_in_progress",
    "verification": "unknown",
    "identity": "unbound",
    "barrier": "none",
    "reason": "form_ready",
    "evidence": ["valid_form", "submit_enabled"],
    "fresh": true,
    "next": "observe"
  },
  "elapsed_ms": 1450
}
```

Map the same safe projection to `browser_observe`, `browser_get_status`, runner observations, final task evidence and the session card. Keep compact control fields available even when long tool output is externalized. Include a safe site label from the main process. Do not forward internal URLs, identities, pending intent details or raw provider errors. If the hosted decision wire schema is closed, inject a bounded allowlisted summary into an existing supported context field or handle the gate locally. No new remote browser API is required.

### 4.2 Result semantics

| Condition | Wait result | Workflow consequence |
| --- | --- | --- |
| Current target observed | `matched` | Resume validation. Match only proves the specified predicate. |
| Intervention or correctable block | `blocked` plus reason | Join or offer the appropriate intervention. Do not report the goal complete. |
| Local time exhausted | `timed_out` | One allowed diagnostic if budget remains, then partial with reason. |
| User stopped or task cancelled | `cancelled` | Cancelled, no further action. |
| Session, authority or wait expired | `interrupted` | Preserve checkpoint and require review. |
| Invalid request, infrastructure or provider failure | `failed` plus safe reason | No inference about authentication. Respect retry limit. |

Keep transport delivery separate from domain outcome. Normalize results before producing chat metadata, job status, compact tool previews and batch summaries. For `browser_execute_task`, only `completed` maps to task success. Preserve partial, interrupted, cancelled and failed. For a wait, `matched` means the wait succeeded. A blocked or expired wait cannot become a completed browser goal. If legacy consumers require a success boolean for a terminal tool, derive it from its domain outcome. A live waiting job is nonterminal. Keep one result keyed by the original job and tool call. Worker events are never injected into chat as synthetic user messages.

### 4.3 Progress and time budgets

Create a main-process `BrowserProgressGuard` shared by all browser entry points, including script evaluation and sign-in. Bind attempts to the host's workflow item, target, intended account and logical step, independent of the model's goal wording. A retry in the same item reuses that key across task IDs and reloads. New sessions or switching login methods cannot restore the item's total budget.

- Compare a canonical tuple of significant form stage, relevant enabled/valid state, target access, authentication, identity, verification and reconciled effect. Exclude timestamps, URL query, cosmetic text, observation IDs, revisions and script source. Record repeated cycles as well as identical snapshots.
- Allow at most two model-directed diagnostic attempts on an unchanged step. Return cached assessment for repeated status queries and end the model loop when the budget is exhausted. Tool wrappers must enforce a typed park or terminal outcome, even if the caller ignores advice. Block free-form scripts as a fallback during sign-in waits. Exempt Stop, user control, safe status display and required local safety checks.
- Allow one bounded retry after a transient decision timeout if no input was dispatched and active time remains. Two consecutive provider failures end automatic attempts. Do not classify these as verification. Keep the existing stricter route, request, recovery and step ceilings.
- Proposed cumulative limit of 60 active seconds without verified progress across oscillating stages. One semantic or vision diagnostic per ambiguous step counts toward the two attempts. User-selected read-only Recheck gets one fresh sample and cannot dispatch input or reset spent task budgets.
- Preserve active runtime for site processing. Freeze only the affected item during a user wait. Use monotonic time for live budgets. The current handoff defaults in `config/managedBrowser.ts` are 10 minutes, extendable to 60 minutes from first entry. Apply the same bounded clock to email confirmation. An email wait can remain automation-owned with sparse local observation. It is not a takeover. Use the earlier remaining global safety deadline where applicable. Recheck expiry after system sleep. Never renew a deadline on duplicate events.

## 5. Continuation protocol

Create `service/browserLogin/AuthenticationTransitionService.ts` for serialized state reduction and `service/browserDecision/BrowserStateWaitService.ts` for pending subscriptions. Keep a main-process mailbox per session. Long waits release the mailbox. All completions return through it with generation checks. Route clock expiry, worker exit, control IPC and cancellation through the same transition rules.

| From | Trigger | To and mandatory work |
| --- | --- | --- |
| Running | Step requires proof or form is settling | Save checkpoint, arm listener, enter waiting for site. |
| Waiting for site | Fresh qualifying state | Atomically claim and queue for verification. A blocker routes to its own branch. |
| Waiting for site | User action needed | Save intervention and deadline, set job wait, park. For takeover suspend observation before transferring control. |
| Waiting for user | Managed email confirmation arrives under automation ownership | End the email wait, then queue one verification. |
| Waiting for user | Authorized release or card resolution | Resolve only the matching cause. Remain paused if any other blocker survives. |
| Paused or user-owned | Page activity or model request | No autonomous resume. Only authorized controls may release. |
| Queued | Capacity granted | Recheck generation, authority and deadlines. Reobserve under a new reference revision. |
| Verifying | Blocker persists or new blocker appears | Repark within remaining budgets or finish partial. No duplicate prompts. |
| Verifying | Correct account and next step still needed | Continue from fresh state through normal runner gates. |
| Verifying | Effect already confirmed | Skip it. Continue from next unfinished step or finish with evidence. |
| Any nonterminal | Stop, expiry, revoked access, session loss or restart | Fence generation, settle once and clean up. Cancelled or interrupted by cause. |

### 5.1 Race-free wait and wake

1. **Enter.** Check browser AI availability, session ownership, task control, effective site policy and outstanding actions. Allocate generation G and immutable deadline. Commit the wait and cursor before dropping execution capacity. When the task is already waiting, join only on matching owner and operation.
2. **Arm.** Register the local waiter and abort callback before worker subscription. Recheck cancellation and inspect the initial fresh sample plus any newer buffered event. Re-read after gaps. Evaluate state as a condition, not just an edge. A match before subscription must not be lost.
3. **Claim.** Under the mailbox, check the current generation, user-control generation, eligibility and nonterminal parent. Conditionally update the durable wait row from waiting to queued where generation and owner match. Exactly one affected row grants one queue entry. Ignore double-clicks, repeated events, stale timers and late provider replies. Cancellation immediately fences queued work even before its durable update completes.
4. **Revalidate.** Reacquire execution capacity fairly. Recheck origin, tab, account, control, active budget, frozen provider configuration and permission revision. Discard pinned observations, pending model decisions, coordinates and approvals whose scope or page has changed. Reobserve. If an intervention ended without evidence, report what is missing. Do not loop back to the same user request indefinitely.
5. **Continue.** For a wait tool, resolve its single result. For a runner, resume the same planning loop at the next unmet condition. Never restore a captured click or stale selector. If input may have been sent, reconcile first. Rerun the normal risk and approval checks immediately before dispatch.
6. **Settle.** In a finally path detach listeners, clear timers, close intervention accounting, balance acquired permits and release wait ownership. Preserve the running task's session lease until normal cleanup. Every cleanup operation is idempotent and generation-specific.

### 5.2 Manual control and identity

Route `BROWSER_TASK_RESUME`, `MANAGED_BROWSER_RESUME` and `MANAGED_BROWSER_VERIFY_MANUAL_LOGIN` through the same ownership check in `main-process/communication/managed-browser-ipc.ts`. Check authenticated renderer, profile, conversation, owner task, session and active intervention ID. Never accept a model-initiated control release. Stop remains effective even if AI becomes unavailable.

A release allows reassessment. Manual-login verification reads the authorized page only after explicit user action. A closed handoff window, challenge dismissal, `ready` transition or successful credential fill alone cannot release the authentication gate. Align `HandoffCoordinator` with explicit resolution reasons so a disappearing window cannot accidentally count as success. Preserve explicit pause separately. A verified identity mismatch parks the task and prevents fallback to another account. Approval and credential cards resolve only their own gates.

### 5.3 Batch scheduling

Replace the whole-run semaphore lifetime in `runBrowserTasksTool.ts` with cooperative runnable slices. Maintain one ordered result position and a live continuation for each admitted lane. A lane waiting on a user or an extended site check yields its execution permit and provider slot. Acquire provider capacity only around actual inference, including retries. Keep the parked session, account lease and session ownership. Respect browser process, memory and domain caps. If all live sessions are occupied, show capacity wait. Do not evict a user's browser to simulate concurrency.

Use a fair FIFO ready queue with one entry per owner and generation. Check dependency conditions before scheduling. Abort removes queued entries without releasing permits never acquired. Track active time and user wait per lane. Aggregate parent `setUserWait` only when all unfinished eligible work is waiting for people and no lane is running. Avoid a single child's clearing another child's wait flag. The conversation-level poller must continue delivering sibling updates. A parent Stop cancels all descendants. A child Stop affects that lane and dependents only. Settle the batch once every item has a terminal outcome.

### 5.4 Completion checks on unfamiliar sites

The existing tool schema accepts URL, text, element and extraction criteria. Keep those for ordinary page goals. For a protected step, attach a host-owned prerequisite to the task plan. A model-supplied criterion cannot weaken it. Compare each proposed postcondition with a pre-action observation and discard criteria already satisfied as evidence of change. If a valid result already exists, verify it in the correct account and skip that step. Otherwise require a new, step-specific outcome. If no safe postcondition can be established, return partial with a request for review.

| Generic fixture | Observable transition | Continuation |
| --- | --- | --- |
| Email-only login | Disabled form → valid enabled form → confirmation instructions → signed-in account controls on target | Wake for form readiness, then wait for confirmation. Verify the destination before opening the editor. |
| Modal on a single-page app | URL unchanged, modal closes and public feed appears | Remain unknown. A later account menu with a matched identity and Sign out supplies positive proof. |
| External identity provider | Provider shows an account → approved return redirects back to target login | Target remains unauthenticated. Stop repeated redirects within the shared budget. |
| Protected write after expiry | Reauthentication succeeds but the draft is missing or a similar post exists | Reconcile the original effect. Never infer publication from successful sign-in or a title match. |

## 6. Persistence and recovery

### 6.1 Proposed schema

Use additive TypeORM entities registered in `config/dbEntities.ts`. Preserve the existing `browser_tasks` cursor and its startup reconciliation. All writes follow `BrowserTaskModule` → model → TypeORM using the existing user database path. No database access in IPC, worker or renderer. A direct tool chain needs a host-issued workflow item and cursor too. Reuse an admitted runner cursor or create a lightweight admission before its first wait or consequential action.

| Table | Columns and constraints |
| --- | --- |
| `browser_auth_waits` | Primary key `ownerKey` (opaque host-issued ID), task ID, workflow item ID, session instance, scope revision, expected account reference nullable, target site reference, logical step ID, generation, control generation, version, phase, cause, target enum set, start and expiry UTC, remaining active ms, diagnostic and provider counters, last state codes, completed step IDs and last safe checkpoint reference. Index task and phase/expiry. |
| `browser_step_effects` | Primary key `effectId`, workflow item ID, step ID, action kind, logical attempt, outcome, local evidence reference nullable, created and updated times. Unique index on workflow item, step and logical attempt. Index unresolved effects by workflow item. |

Generate IDs from trusted host state. Use bounded validated enums and opaque references. Cap serialized wait metadata at 8 KiB, completed IDs at 128 and pending targets at eight. If the checkpoint cannot fit or commit, fail closed before dispatch or resume. Store larger approved work products through their existing owner and keep only a reference. A missing artifact on recovery requires review. No raw chat goal, script, DOM, field values, cookies, tokens, full URL, user identifiers from page text, screenshot or model response in these tables.

Use a per-task serialized transaction for cursor, wait and journal changes. Existing read-merge-upsert helpers must participate in the transaction or use versioned narrow updates so a stale cursor cannot overwrite an intent. The existing `taskId` column is not declared unique. Resolve one admitted row by its primary key and verify scope. Reject ambiguous matches. Do not silently add uniqueness to historical rows. Use a compare-and-set on wait version, phase and generation. A failed compare-and-set grants no permission.

### 6.2 Effect protocol

1. Before external input, check for a completed or unresolved effect for the same host-assigned step, even across a new task ID. Atomically persist intent and the existing cursor journal before dispatch. Include email send, registration, login submit, publish and manual action opportunities in reconciliation.
2. If the worker proves no input was dispatched, record `no_effect`. If input might have landed, record `unknown` until a positive postcondition is observed. A missing outcome after crash is unknown. A timeout does not imply failure at the website.
3. Confirm only against the intended account and target. For publishing, use a unique browser-visible post or draft record correlated with the approved work item. A generic success toast or matching title alone cannot resolve an ambiguous duplicate. For email use the site's new confirmation stage. Separate “email sent” from “signed in”.
4. On return inspect whether the user already performed the next step. Skip proven completion even when the action originated outside the runner. If the result cannot be established, require review. No automatic repeat on missing evidence. A new approved attempt after proven no effect gets a new attempt number.
5. The host owns the logical step key across rewording and replanning. If the new plan cannot be matched to the pending work, stop for review. Never promise exactly-once publication on a third-party site.

### 6.3 Restart, lifecycle and rollback

- A renderer reconnect reads the active job, safe assessment and current control state. Do not recreate workers or redeliver results. A main-process restart has no live owner. Extend startup reconciliation to mark open waits and queued claims interrupted alongside unfinished cursors. Preserve unknown effects. Never rebuild a live job from chat text.
- A user selecting **Review and resume** authorizes a new attempt linked to the original workflow item. Load the existing task definition or ask for missing intent, obtain an authorized session, verify identity and reconcile all effects. Never reuse an old approval, private URL, element handle or grant.
- Keep wait summaries and effect records within the owning task's retention and deletion lifecycle. Purge on authorized history/profile removal. If history is unavailable, refuse automatic recovery. Keep per-session samples only in memory and discard on close.
- `config/SqliteDb.ts` currently enables TypeORM synchronization. Test additive initialization on a copy of a pre-feature database, fresh install, second open and rollback binary. Use feature flags for rollback. Do not drop journal tables or depend on an older binary preserving new state. Block downgrade with outstanding waits until safely interrupted and exported for review under existing data policy.

## 7. Security, UX and diagnostics

Use `BrowserAiAvailabilityService` before any browser AI request or tool parsing and again before continuing. Hosted mode requires hosted enablement. Custom/local mode requires local enablement and valid provider configuration. Preserve the browser-only exception, route freeze, feature enablement and policy checks. Do not apply a hosted-only handler to browser channels. Non-AI Stop and cleanup remain available. No provider request while the user controls the browser. Revocation cancels the waiter and invalidates queued work.

Treat page labels and model classifications as untrusted. Use strict Zod schemas, contextBridge, existing validated handlers, owner checks and main-process projection. Optional visual or semantic inspection uses existing approved capture and redaction paths only, once per ambiguous step. Never capture private input or collect credentials in chat. Deny unsupported capture. An inconclusive model verdict cannot promote authentication or remove a blocker. An authorized visual challenge verdict can request help under existing policy. Keep sensitive login flows in `CaptchaResolutionPolicy` on manual handoff.

Extend `views/components/aiChatV2/ManagedBrowserSessionCard.vue`, `ManagedBrowserHandoffDialog.vue` and `BrowserTaskBatchCard.vue`. Apply updates by task and increasing control/state version. Fetch current safe status after reconnect or a gap. Disable duplicate actions while awaiting acknowledgement. Display the wait cause, expiry, blocked step, progress and accessible controls from PRD §6. Map reason codes locally via `t()` with English fallback in all six locales. Model output never supplies executable controls.

Use bounded reason codes such as `auth_evidence_insufficient`, `verification_pending`, `form_not_ready`, `account_mismatch`, `access_denied`, `decision_unavailable`, `handoff_expired`, `effect_unknown`, `scope_changed` and `session_lost`. Measure host monotonic intervals from first stable proof to claim, queue delay, claim to verified continuation and total wait separately. Count attempts, discarded stale events, inferred versus confirmed states, blocker types and terminal outcomes. Export only approved aggregate counts and timing buckets. No URLs, page text, raw error strings, account or task IDs in metrics.

## 8. Verification plan and rollout

### 8.1 Test strategy

Use synthetic local pages with randomized selectors, translations and route names. Simulate delayed verification by changing ordinary fixture controls. Do not use production accounts or real challenge services. A local fixture records action counts and expected ground truth for assertions only. The detector must have no access to the oracle. Hold out a previously unseen layout and domain until acceptance. Exercise Chromium in Electron and deterministic fake clocks in unit tests.

| PRD coverage | Test surface | Critical assertions |
| --- | --- | --- |
| A01–A06, AC01–04, AC08, AC12 | Extend `test/vitest/main/managedBrowser/genericSignInAdapter.test.ts`. Add collector and reducer tests. | Negative pairs, multilingual labels, same-URL changes, redirect chains, iframe denial, contradictory evidence, no-password forms, wrong account, logout and denied workspace. |
| W01–W05, AC03, AC07, AC13 | Add wait-service, tool projection and guard tests under `test/vitest/main/`. Extend `browserDecision/browserTaskRunner.test.ts` there. | Initial match, change during arm, gap and duplicate, unchanged revision churn, alternate scripts, repeated deadline, no repeated inference, truthful failure. |
| R01–R03, R06, AC05–06, AC11 | Extend `test/vitest/main/browserAgents/handoffCoordinator.test.ts` and control IPC tests. | 120-second wait, expiry, extension cap, user pause plus challenge, Stop race, release after revoked access, no capture or input under takeover. |
| R04–R05, AC09, AC13 | TypeORM integration in `test/modules/` with disposable databases | Kill before and after each journal boundary, stale update, missing checkpoint, duplicate claim, restart and manual completion. Count at most one external dispatch for unresolved effects. |
| B01–B03, AC08, AC10–12 | Batch scheduler and lease tests | One execution slot, spare and exhausted browser capacity, same account, held lease, provider queue cancellation, sibling waits, no permit leaks. |
| B04, AC05, AC12–14 | Component tests in `test/vitest/main/components/` for each changed card or dialog | All six languages, accessible state, correct actions, reconnect, duplicate clicks, redaction and no unknown key fallback. |
| End-to-end AC01–14 | Extend `test/e2e/specs/browserSignIn.test.ts` and add `browserAuthResume.test.ts` | Use real tool dispatch, control IPC and local fixture pages. Assert exactly one result per call, correct final state, side-effect counts and no secret-bearing traces. |

Add adversarial cases for an article quoting “Sign out”, a public author avatar, hidden login forms, an authorization redirect to a lookalike origin, a stale success from the previous page, page instructions pretending to be system commands, and a provider reporting success despite an unchanged browser. Exercise races with reordered events and process sleep. Check listener and timer counts return to baseline after 100 wait/cancel cycles. Run the existing main and module suites, `yarn test:components`, `yarn build:e2e` and `yarn test:e2e` for implementation sign-off.

### 8.2 Delivery order

1. Add reducer, event validation, fixtures and instrumentation behind an observation-only flag. Compare assessments with fixture truth and current outcomes without granting any new actions.
2. Correct generic success paths, result projection, async handoff and progress limits. Ship these safeguards independently of automatic continuation. Gate on AC01, AC03, AC06, AC07 and AC14.
3. Add journaling, the wait tool and runner continuation for opted-in live single tasks. Require all applicable P0 acceptance cases, no stale claims, no duplicate effects, no missed positive fixture and the PRD latency target. Disable automatic continuation on protocol mismatch.
4. Add cooperative batch scheduling, authorized session reuse and complete UI. Require all AC01–14, including supported positive cases with vision disabled. Compare unattended completions and intervention rates by blocker category.
5. Roll back by disabling new admissions, fencing live generations and preserving interrupted checkpoints. Keep Stop available. Retain stricter authentication evidence, redaction, journal and approval checks. Re-enable only after regression tests reproduce and resolve the incident.

A site that hides all reliable identity and access signals, requires an unsupported popup or never completes its verification can remain blocked. The expected result is a specific explanation and preserved task state. Platform-independent operation depends on observable evidence and authorized control.

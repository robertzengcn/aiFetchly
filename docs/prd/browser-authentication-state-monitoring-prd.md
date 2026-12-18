# Browser authentication state monitoring and automatic workflow resume

## 1. Product decision

| Item | Value |
| --- | --- |
| Status | Proposed desktop PRD, version 1.0, 2026-12-18 |
| Owners | Browser Automation, Chat Runtime, Desktop UX, QA |
| Baseline | AiFetchly at `9b3606335` |
| Engineering contract | [Technical design](browser-authentication-state-monitoring-technical-design.md) |
| Related contracts | [Browser decision acceleration](browser-decision-acceleration-prd.md), [Managed browser](puppeteer-managed-social-browser-prd.md), [Vision assist](browser-vision-assist-prd.md) |

A user should be able to start a browser workflow, leave it running, and return to either a verified result or a specific request for help. When a website finishes a background check or establishes a signed-in session, AiFetchly must notice and continue the right task without another chat message. When a person takes over the browser, only that person can return control. The workflow then verifies where they landed and continues the remaining work.

**Platform independence is a release requirement.** The same product must work on a previously unseen site using browser-visible behavior. No platform API, personal access token, private endpoint, hardcoded domain, site-specific selector or per-site integration is required. Existing site permissions and account boundaries still apply. Some sites cannot provide enough evidence for unattended operation. In those cases the product must explain the uncertainty and preserve the work.

This proposal refines how existing sign-in, user intervention and browser task completion work. It preserves current approval, challenge, privacy, user-control and restart safeguards. All timings below are proposed defaults to validate with fixtures.

## 2. Problem and user outcomes

A December 2026 desktop trace showed an email-only login with a disabled submit button and evidence of a verification widget. Across two attempts chat issued 55 script evaluations. Three hosted decisions expired before taking a browser action. The chat tool recorded success for failed tasks. A handoff call expired at 90 seconds while the session remained in user control. The trace did not establish the website's reason for disabling submission.

These are different problems. A disabled button may mean invalid input, pending verification, an incomplete form or a site fault. A model deadline says nothing about whether the website has signed the user in. Users need an accurate reason and a bounded wait.

| User | Expected outcome |
| --- | --- |
| Operator running a publishing batch | One login pauses only the affected item. Other eligible sites continue. Completed articles are never submitted again by recovery. |
| User connecting an unfamiliar website | The app detects email links, a regular login, or an external sign-in and checks the destination before continuing. |
| User taking control for a security check | The agent stops interacting. After I return control, it detects changes I made and continues without asking me to repeat them. |
| User with several accounts | The agent checks the intended account before writing. A different signed-in account produces a clear stop. |
| User returning after a crash | I can review the last verified step and any uncertain action before choosing whether to recover. |

### Out of scope

- Solving or bypassing interactive verification, changing website protections, replaying challenge responses, scraping credentials or automatically approving MFA.
- New inbox access, automatic magic-link extraction, storage of one-time secrets, or new permissions to read another tab, profile or origin.
- A generic workflow scheduler for arbitrary chat messages. Parallel progress applies to explicitly independent scheduled items and browser batch lanes.
- Automatic replay after restart, automatic publication approval, or a guarantee of successful unattended login on every website.

## 3. What the user sees

### 3.1 Email-only sign-in on an unfamiliar site

1. The workflow opens the authorized site and checks for an existing session. If the editor is already accessible and the intended account is verified, it skips login.
2. On the sign-in form it uses the authorized email flow. When the submit control is disabled, the card shows the observed reason or “Waiting for the sign-in form to become ready”. A passive widget alone never produces a request to solve a challenge.
3. When the control becomes enabled, the runner takes a fresh observation, checks that submission is still required and allowed, and submits once. If the site already advanced, it skips submission.
4. A message asking the user to check their email changes the card to “Open the sign-in link in the managed browser”. No password card appears for an email-only flow. A link opened in a different browser may leave this session unchanged.
5. If the managed page updates by itself and the app still has control, it verifies the destination and continues. If the user took control, they select **Return control** first. No additional “continue” chat turn is needed.
6. The workflow verifies account identity, editor access and prior publication state. It proceeds under the original approval rules. It records completion only after a verified result.

### 3.2 Other journeys

| Journey | Expected behavior |
| --- | --- |
| Single-page app replaces the login modal in place | Observe the account controls and protected area even if the URL stays identical. |
| Identity provider redirects through other domains | Treat the provider as an intermediate step. Verify the relying site after return. Respect domain and popup rules. |
| Expired session midway through editing | Preserve completed steps, pause new writes, reauthenticate, then inspect the draft before resuming. |
| User finishes the task manually | Verify the result and skip the completed step. If publication is uncertain, request review. |
| Verification never becomes actionable | Explain that sign-in could not be confirmed, offer a bounded recheck or user control, and park the item. |
| App restarts during a wait | Show an interrupted item. User-initiated recovery rechecks the site in a newly authorized session. |

## 4. Product state model

The browser reports separate facts about authentication, site verification and control. A page may be signed in and still require an additional security check before a particular action.

| Dimension | States | Meaning |
| --- | --- | --- |
| Authentication | `unknown`, `unauthenticated`, `login_in_progress`, `email_confirmation_required`, `otp_required`, `authenticated`, `login_failed`, `session_expired` | What is known about sign-in on the target site |
| Site verification | `unknown`, `none`, `pending`, `interaction_required`, `completed`, `failed` | Whether a check affects the current step |
| Identity | `unbound`, `unverified`, `matched`, `mismatch` | Whether the visible session agrees with the authorized account |
| Control | Automation, user, explicitly paused, stopped | Who may operate the browser |
| Workflow | Running, waiting for site, waiting for user, verifying, queued to resume, terminal | What the task is doing and why |

A ready browser can display a public page. Successful verification can simply enable an email button. Successful login can still leave the user without publishing rights. The workflow checks each condition separately.

## 5. Functional requirements

### P0 — Observe and classify

| ID | Required behavior |
| --- | --- |
| A01 | Evaluate the current page on admission, after sign-in actions, on relevant browser changes, after returning control and before protected work. Detect redirects, same-URL changes, delayed rendering and session expiry. Ignore unrelated animation, clocks, ads and background tabs. |
| A02 | Recognize visible password, email-only, multi-step, registration, OTP and external sign-in flows. Use visible roles, accessibility labels, form semantics and changes over time. Password absence never implies success. |
| A03 | Require positive, current evidence from the intended site for authentication. A redirect, disappearing form, avatar alone, new cookie, changed storage, enabled button, successful tool call or model judgment alone is insufficient. Conflicts produce uncertainty or a specific blocker. |
| A04 | Track interactive verification separately. Distinguish a passive integration, a pending check, an actual request for interaction and a technical error. Preserve the existing visual confirmation policy. Never ask a user to find an invisible checkbox. |
| A05 | Validate the intended account before account-bound effects. A wrong account blocks the action. An unverified identity requires a safe account check or explicit user identification of the session under existing account policy. Never silently bind a public session to a saved account. |
| A06 | Recognize a true return to sign-in after prior authentication as possible expiry. Invalidate stale evidence immediately. Preserve the last confirmed workflow step. A transient missing element alone cannot prove expiry. |

### P0 — Notify the LLM and bound retries

| ID | Required behavior |
| --- | --- |
| W01 | Expose a compact, versioned assessment in status, observation, runner input and wait results. Include the relevant site, reason, evidence categories, next permitted action and evidence freshness. Never rely on the LLM remembering the previous turn. |
| W02 | Provide `browser_wait_for_state` for direct chat and the equivalent internal wait for the runner. Check immediately, then wait locally without repeated model calls. Resolve on the requested state, a blocker, timeout, cancellation or session loss. Never miss a change that occurs during registration. |
| W03 | Enforce a shared progress limit across task execution, observations, scripts, screenshots, sign-in, reloads and replanning. Varying a script or tool name cannot extend an unchanged login. Keep status, cancellation and user control available. |
| W04 | Report decision-provider failures independently from page state. Propagate actual task outcomes into chat history and job summaries. A transport success with a failed task must stay failed. Never fall back to unbounded script inspection. |
| W05 | During an identified login wait, suppress provider polling and automatic duplicate submissions. A materially different page permits reassessment. Cosmetic changes and a new observation ID do not reset limits. |

### P0 — Resume safely

| ID | Required behavior |
| --- | --- |
| R01 | Save the intended next step, completed steps, scope, budgets and effect status before parking. Resume automatically in the same live run when the blocker clears and automation still owns the browser. Reobserve first. |
| R02 | A manual takeover, explicit pause, approval or credential card requires its own authorized resolution. Activity on the page cannot return control. On release, discard stale decisions, references and approvals whose scope changed. Recheck before any action. |
| R03 | Recheck the intended destination, access, account, task validity and remaining work. Login success cannot satisfy an article publication goal. Completion criteria already true before login, such as a domain substring, cannot establish authentication. |
| R04 | Preserve mutation history across waits and retries. Skip confirmed effects, check uncertain effects read-only, and require review if unresolved. Never automatically repeat a potentially sent email, sign-in submission, registration, publish, deletion or other external write. |
| R05 | Stop, cancellation, expiry, revoked access, session loss and restart invalidate pending continuation. Late events cannot revive the task. Reopening an interrupted workflow requires user action and a new assessment. |
| R06 | Replace the standalone 90-second handoff ceiling with the same bounded user-wait lifecycle used by the runner. Keep Stop available and respect the existing maximum handoff window. |

### P1 — Scale across workflows

| ID | Required behavior |
| --- | --- |
| B01 | Park a blocked batch item and run another eligible independent item, including with one execution slot. Retain the parked browser and its account isolation within resource limits. Dependent work remains blocked. Show any capacity limit explicitly. |
| B02 | Reuse an existing authorized session through the managed profile and sign-in services. Verify it on the target site at each new task. Never copy session data between accounts or sites. |
| B03 | Where permitted, use one bounded semantic or visual assessment for ambiguous interfaces. The deterministic path must remain usable without vision. Model output may suggest a safe check and cannot grant authority. |
| B04 | Display progress and the source of a block in chat, the session card and the batch result. Restore these views after a renderer reload without restarting the task. |

### Optional later work

Locally remembered hints about previously successful account controls may improve observation priority. Hints must expire, contain no credentials, and be revalidated against live evidence. The first release must pass the unfamiliar-site tests without hints.

## 6. Waiting, controls and notifications

| Condition | Default behavior | Resolution |
| --- | --- | --- |
| Site processing a form or verification | Observe locally for up to 20 seconds | Continue on relevant change. Otherwise report the specific stall once. |
| No change after inspection | At most two diagnostic attempts per unchanged step | Park for review or return a bounded partial result. |
| Two consecutive decision-provider failures on one step | Stop automatic retries | Report provider failure and preserve the cursor. |
| Email confirmation outside the browser | Show one waiting card with deadline | Observe the authorized target while automation owns it. Offer takeover or Stop. |
| Confirmed interactive check or MFA | Request appropriate user intervention | User returns control. Verify the page before continuing. |
| Explicit pause or takeover | No autonomous browser activity | User chooses Resume or Return control. |
| Unknown write effect or account mismatch | Explain which check failed | Allow read-only reconciliation or user review. No automatic write. |

- Display the site, task, safe account label, last verified step, wait reason, remaining time and available controls. Never display raw challenge data or sensitive values. Use text and accessible status announcements in addition to color.
- Offer **Show browser**, **Take control**, **Return control**, **Recheck**, **Extend** and **Stop** only when valid. Recheck is read-only. Extension respects the existing cap. No control can programmatically declare login successful.
- Notify once on entry to a user-required state. Update the same card on progress, expiry and recovery. No repeated alerts from DOM churn. Do not steal focus while another task is running.
- Localize all labels, status explanations and actions in English, Chinese, Spanish, French, German and Japanese. Use existing translation keys where suitable and English fallback.
- Site waits consume active time. Human waits freeze only the affected work's active budget. Absolute expiry and stop remain effective. If no safe retry remains, show a truthful partial, failed or interrupted outcome.

## 7. Release acceptance

All P0 items are required for live single tasks. P1 is required before advertising unattended multi-site batches. Test on controlled browser fixtures with no external accounts or real publishing.

| ID | Demonstration | Pass condition |
| --- | --- | --- |
| AC01 | Anonymous homepage, disappearing login modal, public avatar and a new cookie | No authenticated transition or account-bound write. |
| AC02 | Password login with redirect and email-only login with same-URL completion | Both resume once with positive target-site evidence and no extra user chat. |
| AC03 | Passive badge, pending invisible check, enabled button, visible challenge | Only confirmed interaction requests takeover. An enabled button releases the form wait without claiming login. |
| AC04 | External sign-in succeeds at provider but fails on return | No target-site success. Disallowed popups and domains stay blocked. |
| AC05 | User completes verification while holding control | No input, screenshot or automatic return. One authorized release triggers one fresh assessment. |
| AC06 | Human takes over for 120 seconds within the configured window | No 90-second chat failure. Stop and expiry both work. |
| AC07 | Unchanged page, changing ads, varied script calls and repeated model deadlines | Bounded attempts, no model polling, accurate provider error and a single actionable status. |
| AC08 | Account switches, session expires or publishing access is denied | No wrong-account action. Resume only after fresh matching evidence and permission checks. |
| AC09 | Manual publish, crash after dispatch, duplicate event or double Resume | No duplicate publication. Uncertain effects require reconciliation. Restart never silently runs a write. |
| AC10 | Three independent items with one execution slot and spare session capacity | A parks, B and C finish, A resumes once. A dependent item and a same-account competitor cannot bypass locks. |
| AC11 | Late event following Stop, disabled AI, stale page revision or closed session | No wake or effect. All observers, timers and reservations are released. |
| AC12 | Unknown domains with randomized selectors, six languages, missing vision and withheld identity | No site-specific configuration. Unsupported evidence produces an understandable safe stop. |
| AC13 | Sign-in during wait registration, renderer reload, and competing same-session chat | No missed change, duplicate tool result or second writer. |
| AC14 | Sensitive inputs and malicious page instructions | Secrets absent from chat, IPC projections, logs and checkpoints. Page content cannot trigger an action or override policy. |

## 8. Success measures and launch

Proposed lab gates are zero false authenticated transitions on the negative fixture suite, zero duplicate effects, zero stale or unauthorized resumes, zero repeated model calls during local waiting, and p95 under two seconds from stable qualifying evidence to a queued continuation on an idle desktop. Measure scheduler delay separately. Record the proportion of supported positive fixtures that resume successfully so a detector that always returns unknown cannot pass.

Track aggregate wait duration, outcome by reason, intervention rate, prevented duplicate attempts, provider deadlines, resumed-to-completed ratio and false-positive reports. Compare against a baseline gathered during observation-only rollout. Store no raw page content, site URLs or account identifiers in product metrics.

Roll out first in observation-only mode, then to opted-in single tasks, then independent batches. Disable automatic continuation immediately on any confirmed wrong-account action, duplicate effect, unsafe control transfer or secret disclosure. Preserve checkpoints for review. See the [technical design](browser-authentication-state-monitoring-technical-design.md) for gates, test coverage and fallback behavior.

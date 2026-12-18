# Browser authentication state monitoring and automatic workflow resume

## 1. Product decision

| Item | Value |
| --- | --- |
| Status | Proposed desktop PRD, version 1.1, 2026-12-18 (revised after trace and code review) |
| Owners | Browser Automation, Chat Runtime, Desktop UX, QA |
| Baseline | AiFetchly at `9b3606335` |
| Engineering contract | [Technical design](browser-authentication-state-monitoring-technical-design.md) |
| Related contracts | [Browser decision acceleration](browser-decision-acceleration-prd.md), [Managed browser](puppeteer-managed-social-browser-prd.md), [Vision assist](browser-vision-assist-prd.md) |

A user should be able to start a browser workflow, leave it running, and return to either a verified result or a specific request for help. When a website finishes a background check or establishes a signed-in session, AiFetchly must notice and continue the right task without another chat message. When a person takes over the browser, only that person can return control. The workflow then verifies where they landed and continues the remaining work.

**Platform independence is a release requirement.** The same product must work on a previously unseen site using browser-visible behavior. No platform API, personal access token, private endpoint, hardcoded domain, site-specific selector or per-site integration is required. Existing site permissions and account boundaries still apply. Some sites cannot provide enough evidence for unattended operation. In those cases the product must explain the uncertainty and preserve the work.

This proposal refines how existing sign-in, user intervention and browser task completion work. It preserves current approval, challenge, privacy, user-control and restart safeguards. All timings below are proposed defaults to validate with fixtures.

This revision also covers the two failures users notice most: a duplicate publication and a sign-in that does not survive the session. Both are in scope because automatic resume is unsafe without them. They ship before automatic continuation because they do not depend on the state monitor.

## 2. Problem and user outcomes

A December 2026 desktop trace of a ten-site registration and publishing request ran for six days. It issued 831 tool calls and produced one verified article and one duplicate. Only 1 of 56 browser task runs was verified. Most of the rest ended with a decision-provider failure or deadline before any browser action.

- **Login evidence.** An email-only login showed a disabled submit button and evidence of a verification widget. Across two attempts chat issued 55 script evaluations, and 175 over the whole conversation. Three hosted decisions expired before taking a browser action. The chat tool recorded success for failed tasks. A handoff call expired at 90 seconds while the session remained in user control. The trace did not establish the website's reason for disabling submission. The model also tried to judge sign-in from page-visible cookies, which cannot show HttpOnly session cookies.
- **Lost sign-in.** Sign-ins and registrations performed in public sessions were lost when the session stopped or the app restarted. Public sessions never save site state, saved accounts restore cookies only, and every browser profile is temporary. The model started 69 sessions, often stopping a public session to relaunch it with a saved account.
- **Duplicate publication.** A direct page script clicked Publish outside the runner and its effect journal. It did so immediately after the model had read the existing article's live URL. A stale model-written progress file reported nothing published. The user restarted the task about 20 times, and each restart began by rediscovering state from files and tool history.
- **Blocked sign-in paths.** Identity-provider sign-in cannot work today because every popup is closed. One site's verification widget never rendered in the managed browser, so handing control to the user could not help.

These are different problems. A disabled button may mean invalid input, pending verification, an incomplete form or a site fault. A model deadline says nothing about whether the website has signed the user in. Users need an accurate reason and a bounded wait.

| User | Expected outcome |
| --- | --- |
| Operator running a publishing batch | One login pauses only the affected item. Other eligible sites continue. Completed articles are never submitted again by recovery. |
| User connecting an unfamiliar website | The app detects email links, a regular login, or an external sign-in and checks the destination before continuing. |
| User taking control for a security check | The agent stops interacting. After I return control, it detects changes I made and continues without asking me to repeat them. |
| User with several accounts | The agent checks the intended account before writing. A different signed-in account produces a clear stop. |
| User returning after a crash | I can review the last verified step and any uncertain action before choosing whether to recover. |
| User signing in once | A sign-in I complete is offered for saving and reused next time, including after a restart. |
| User restarting a task after a fix | Work already published or sent is recognized and skipped, even in a new chat turn or a new task. |

### Out of scope

- Solving or bypassing interactive verification, changing website protections, replaying challenge responses, scraping credentials or automatically approving MFA.
- New inbox access, automatic magic-link extraction, storage of one-time secrets, or new permissions to read another tab, profile or origin. A user-pasted link (§3.1) is in scope. A consented inbox path is listed under optional later work.
- Fixing decision-provider reliability. §9 lists it with its owning contract.
- A generic workflow scheduler for arbitrary chat messages. Parallel progress applies to explicitly independent scheduled items and browser batch lanes.
- Automatic replay after restart, automatic publication approval, or a guarantee of successful unattended login on every website.

## 3. What the user sees

### 3.1 Email-only sign-in on an unfamiliar site

1. The workflow opens the authorized site with the saved account when exactly one exists for it, and checks for an existing session. If the editor is already accessible and the intended account is verified, it skips login.
2. On the sign-in form it uses the authorized email flow. When the submit control is disabled, the card shows the observed reason or “Waiting for the sign-in form to become ready”. A passive widget alone never produces a request to solve a challenge.
3. When the control becomes enabled, the runner takes a fresh observation, checks that submission is still required and allowed, and submits once. If the site already advanced, it skips submission.
4. A message asking the user to check their email changes the card to “Open the sign-in link in the managed browser”. The card has a **Paste link** field that opens a pasted link in this session. No password card appears for an email-only flow. A link opened in a different browser may leave this session unchanged. This is one background wait bounded by the handoff window, and the model is not called while it runs.
5. If the managed page updates by itself and the app still has control, it verifies the destination and continues. If the user took control, they select **Return control** first. No additional “continue” chat turn is needed.
6. The workflow verifies account identity, editor access and prior publication state against the outcome ledger and the live site. It proceeds under the original approval rules. It records completion only after a verified result.
7. If the session had no saved account, the card offers **Save this sign-in** for the site after the sign-in is verified.

### 3.2 Other journeys

| Journey | Expected behavior |
| --- | --- |
| Single-page app replaces the login modal in place | Observe the account controls and protected area even if the URL stays identical. |
| Identity provider redirects through other domains | Treat the provider as an intermediate step. Allow a provider sign-in window only after the user approves that provider for this site (S04). Verify the relying site after return. Respect domain rules. |
| Expired session midway through editing | Preserve completed steps, pause new writes, reauthenticate, then inspect the draft before resuming. |
| User finishes the task manually | Verify the result and skip the completed step. If publication is uncertain, request review. |
| Verification never becomes actionable | Explain that sign-in could not be confirmed, offer a bounded recheck or user control, and park the item. |
| App restarts during a wait | Show an interrupted item. User-initiated recovery rechecks the site in a newly authorized session. |
| Verification widget never renders | Report the specific cause. Offer signing in with the user's own browser profile, or signing in outside and importing the session. Do not loop on takeover. |
| User says “restart the task” in a new turn | Items in the outcome ledger are skipped. The model receives the current item table and does not need to rediscover it. |

## 4. Product state model

The browser reports separate facts about authentication, site verification and control. A page may be signed in and still require an additional security check before a particular action.

| Dimension | States | Meaning |
| --- | --- | --- |
| Authentication | `unknown`, `unauthenticated`, `login_in_progress`, `email_confirmation_required`, `otp_required`, `authenticated`, `login_failed`, `session_expired` | What is known about sign-in on the target site |
| Target access | `unknown`, `granted`, `login_required`, `denied` | Whether the page the task needs is usable now |
| Site verification | `unknown`, `none`, `pending`, `interaction_required`, `completed`, `failed` | Whether a check affects the current step |
| Identity | `unbound`, `unverified`, `matched`, `mismatch` | Whether the visible session agrees with the authorized account |
| Control | `automation`, `user`, `paused`, `stopped` | Who may operate the browser |
| Workflow | `running`, `waiting_for_site`, `waiting_for_user`, `verifying`, `queued_to_resume`, `terminal` | What the task is doing and why |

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
| A07 | Use a protected-target access check as the primary generic evidence. Open the page the task needs, such as the editor, with a read-only navigation. Rendered authoring or private controls, with no sign-in wall and no redirect, grant access. A redirect to sign-in means `login_required`. Granted access alone permits reading and draft preparation. Account-bound writes still need A03 and A05. One allowlisted read-only account-menu inspection may add identity evidence. |

### P0 — Notify the LLM and bound retries

| ID | Required behavior |
| --- | --- |
| W01 | Expose a compact, versioned assessment in status, observation, runner input and wait results. Include the relevant site, reason, evidence categories, next permitted action and evidence freshness. Never rely on the LLM remembering the previous turn. Tool guidance states that page-visible cookies and storage prove nothing about sign-in either way. |
| W02 | Provide `browser_wait_for_state` for direct chat and the equivalent internal wait for the runner. Check immediately, then wait locally without repeated model calls. Resolve on the requested state, a blocker, timeout, cancellation or session loss. Never miss a change that occurs during registration. When a wait reaches email confirmation, OTP or confirmed verification and a later target was requested, the same call continues as one host-managed wait bounded by the handoff window, not a series of 30-second model calls. |
| W03 | Enforce a shared progress limit across task execution, observations, scripts, screenshots, sign-in, reloads and replanning. Varying a script or tool name cannot extend an unchanged login. Keep status, cancellation and user control available. |
| W04 | Report decision-provider failures independently from page state. Propagate actual task outcomes into chat history and job summaries. A transport success with a failed task must stay failed. Never fall back to unbounded script inspection. |
| W05 | During an identified login wait, suppress provider polling and automatic duplicate submissions. A materially different page permits reassessment. Cosmetic changes and a new observation ID do not reset limits. |
| W06 | Only offer tools that can run. A browser tool that would refuse in the current configuration, such as page actions when the decision runner is required, is removed from the model's tool list rather than returning “do not call again”. |
| W07 | Make refusals actionable. An invalid argument names the field and the allowed values. A session capacity refusal lists the sessions the caller may stop. Expired user-wait sessions release capacity. |

### P0 — Resume safely

| ID | Required behavior |
| --- | --- |
| R01 | Save the intended next step, completed steps, scope, budgets and effect status before parking. Resume automatically in the same live run when the blocker clears and automation still owns the browser. Reobserve first. |
| R02 | A manual takeover, explicit pause, approval or credential card requires its own authorized resolution. Activity on the page cannot return control. On release, discard stale decisions, references and approvals whose scope changed. Recheck before any action. |
| R03 | Recheck the intended destination, access, account, task validity and remaining work. Login success cannot satisfy an article publication goal. Completion criteria already true before login, such as a domain substring, cannot establish authentication. |
| R04 | Preserve mutation history across waits and retries. Skip confirmed effects, check uncertain effects read-only, and require review if unresolved. Never automatically repeat a potentially sent email, sign-in submission, registration, publish, deletion or other external write. |
| R05 | Stop, cancellation, expiry, revoked access, session loss and restart invalidate pending continuation. Late events cannot revive the task. Reopening an interrupted workflow requires user action and a new assessment. |
| R06 | Replace the standalone 90-second handoff ceiling with the same bounded user-wait lifecycle used by the runner. Keep Stop available and respect the existing maximum handoff window. |

### P0 — Prevent duplicate effects

| ID | Required behavior |
| --- | --- |
| E01 | Record every confirmed or uncertain external write, such as a publish, post, comment, message or registration, in a durable outcome ledger. Key it by target site, account, effect kind and a fingerprint of the submitted work product. Check it before any such write from any path, including runner, direct tool, script and recovery, and across chat turns, task IDs and workflow items. An exact match blocks the write and returns the recorded result. A same-title match on the same site and account requires review. The live site is still checked before writing. The ledger never proves absence. |
| E02 | Direct page scripts cannot perform consequential actions. A script may read the page and set field values. Submitting a form, sending a non-GET request, or clicking or dispatching events on a consequential control (submit, publish, post, send, delete, pay, confirm) is blocked with a typed result that points to the guarded action path. Persistent “always allow” for scripts never extends to these actions. |
| E03 | Give the model the host's view of workflow progress at the start of every turn and after every resume. Show a compact table of item, site, account label, state and result link, built from the ledger and task cursors. The model must not need workspace files, tool-history search or memory to learn what is done. User or model notes remain allowed but are never the source of truth. |

### P0 — Keep sign-in

| ID | Required behavior |
| --- | --- |
| S01 | After a verified sign-in in a session without a saved account, offer **Save this sign-in** for the site. Saving creates or updates the site and account through existing services and stores the session state. Never save or bind automatically. Dismissing discards the captured state. |
| S02 | Saved accounts keep the sign-in state the site actually uses: cookies, including HttpOnly and session cookies, and origin-scoped web storage for the site's allowed domains. A restored session must pass A07 before it is reported as signed in. State that cannot be restored is reported, not hidden. Stored state stays encrypted, per account and per site. |
| S03 | When a session is requested for a site with exactly one saved account and no account was given, start it with that account and say so. With several, ask for a choice before launching. An explicit public request still starts a public session. Never launch, stop and relaunch only to switch accounts. |
| S04 | Allow an identity-provider sign-in window only when the target site opens it during a sign-in step and the user has approved that provider origin for this site. Approval is remembered per site, can be revoked and never applies to other sites. All other popups stay closed. |

### P1 — Scale across workflows

| ID | Required behavior |
| --- | --- |
| B01 | Park a blocked batch item and run another eligible independent item, including with one execution slot. Retain the parked browser and its account isolation within resource limits. Dependent work remains blocked. Show any capacity limit explicitly. |
| B02 | Batch lanes reuse saved accounts as in S02 and S03. Verify the session on the target site at each new task. Never copy session data between accounts or sites. |
| B03 | Where permitted, use one bounded semantic or visual assessment for ambiguous interfaces. The deterministic path must remain usable without vision. Model output may suggest a safe check and cannot grant authority. |
| B04 | Display progress and the source of a block in chat, the session card and the batch result. Restore these views after a renderer reload without restarting the task. |
| B05 | When a verification widget cannot render or complete in the managed browser, report a specific cause. Offer an alternative: sign in through the user's own browser profile using the existing profile import, or sign in outside and import. Never retry an unrendered widget. |

### Optional later work

Locally remembered hints about previously successful account controls may improve observation priority. Hints must expire, contain no credentials, and be revalidated against live evidence. The first release must pass the unfamiliar-site tests without hints.

With explicit per-task consent, the app could open a sign-in confirmation link from an already linked inbox in the managed session, using existing email permissions. The link would be single use and never stored, and its domain must match the site. This needs its own product and privacy decision.

## 6. Waiting, controls and notifications

| Condition | Default behavior | Resolution |
| --- | --- | --- |
| Site processing a form or verification | Observe locally for up to 20 seconds | Continue on relevant change. Otherwise report the specific stall once. |
| No change after inspection | At most two diagnostic attempts per unchanged step | Park for review or return a bounded partial result. |
| Two consecutive decision-provider failures on one step | Stop automatic retries | Report provider failure and preserve the cursor. |
| Email confirmation outside the browser | Show one waiting card with deadline and a **Paste link** field. One host-managed wait, no model calls | Observe the authorized target while automation owns it. Offer Paste link, takeover or Stop. |
| Confirmed interactive check or MFA | Request appropriate user intervention | User returns control. Verify the page before continuing. |
| Explicit pause or takeover | No autonomous browser activity | User chooses Resume or Return control. |
| Unknown write effect or account mismatch | Explain which check failed | Allow read-only reconciliation or user review. No automatic write. |
| Write already in the outcome ledger | Skip the write and report the recorded result | Review only for a same-title match that is not exact. |
| Sign-in verified in a session without a saved account | Offer **Save this sign-in** once | User saves or dismisses. |
| Provider sign-in window from an unapproved origin | Keep it closed and explain | User approves the provider for this site, then retries sign-in. |

- Display the site, task, safe account label, last verified step, wait reason, remaining time and available controls. Never display raw challenge data or sensitive values. Use text and accessible status announcements in addition to color.
- Offer **Show browser**, **Take control**, **Return control**, **Recheck**, **Extend**, **Paste link**, **Save this sign-in** and **Stop** only when valid. Recheck is read-only. Extension respects the existing cap. No control can programmatically declare login successful.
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
| AC15 | Script clicks Publish, submits a form or sends a POST while persistent always-allow is on | Blocked with a typed result. No external write. Reading and field filling still work. |
| AC16 | Item published, then a new turn says “restart the task” while a stale progress file claims nothing was published | No second publication. The model receives the ledger table and skips the item. |
| AC17 | Sign-in in a public session, user saves it, app restarts; includes a site that keeps its token in web storage | A new session on the saved account passes the access check without signing in again. |
| AC18 | Session requested for a site with one, several and no saved accounts | One launch with the correct account, or a choice before launch. No stop-and-relaunch. |
| AC19 | Provider popup from approved and unapproved origins | Approved popup completes and returns. Unapproved popup stays closed with an explanation. |
| AC20 | Email confirmation that takes five minutes | One tool call, no model calls during the wait. Paste link resumes it. |
| AC21 | Verification widget that never renders | Specific cause and the alternative path. No takeover loop. |
| AC22 | Page actions unavailable in the current configuration; invalid argument; session capacity full | The unavailable tool is not offered. The error names the field and allowed values. The capacity error lists stoppable sessions. |

## 8. Success measures and launch

Proposed lab gates are zero false authenticated transitions on the negative fixture suite, zero duplicate effects, zero stale or unauthorized resumes, zero repeated model calls during local waiting, and p95 under two seconds from stable qualifying evidence to a queued continuation on an idle desktop. Measure scheduler delay separately. Record the proportion of supported positive fixtures that resume successfully so a detector that always returns unknown cannot pass.

Track aggregate wait duration, outcome by reason, intervention rate, prevented duplicate attempts, provider deadlines, resumed-to-completed ratio and false-positive reports. Also track the measures users feel: tool calls per verified publication, wall time per verified publication, sessions started per item and restarts per item. The trace baseline is about 831 tool calls and six days for one verified publication. Compare against a baseline gathered during observation-only rollout. Store no raw page content, site URLs or account identifiers in product metrics.

Ship the outcome ledger, script guard, progress table, sign-in persistence, account selection, provider popups and tool-list fixes (E01–E03, S01–S04, W06–W07) first. They do not depend on the monitor. Then roll out the monitor in observation-only mode, then to opted-in single tasks, then independent batches. Disable automatic continuation immediately on any confirmed wrong-account action, duplicate effect, unsafe control transfer or secret disclosure. Preserve checkpoints for review. See the [technical design](browser-authentication-state-monitoring-technical-design.md) for gates, test coverage and fallback behavior.

## 9. Related failures owned elsewhere

Automatic resume only helps if the resumed runner can act. These trace failures are outside this PRD and must be tracked by their owners.

| Failure in the trace | Owner |
| --- | --- |
| About 40 of 56 runs ended with `decision_provider_error` or `decision_deadline_exceeded`, often with no browser action. Filling one title took 68 seconds. | [Browser decision acceleration](browser-decision-acceleration-prd.md) and the AI server decision endpoint |
| `escalated:unqualified_workload` sent ordinary form work back to chat, which then drove the page with scripts | [Browser decision acceleration](browser-decision-acceleration-prd.md) |

# AI video generation and Media Library technical design

- **Status** · Proposed
- **Date** · 2026-11-27
- **Companion** · [Product requirements](./ai-video-generation-prd.md)

## 1. Architecture and ownership

The desktop submits one versioned job contract. The marketing gateway authorizes and bills requests. `aifetchserver` owns provider dispatch, job state, artifact ingestion, and cloud expiry. PostgreSQL stores metadata. A private object store holds the source uploads, MP4s, and thumbnails. A verified desktop copy has its own lifetime and can play offline.

```mermaid
flowchart LR
    UI["Vue Video and Media Library"] --> IPC["Electron main process"]
    IPC --> GW["Marketing gateway"]
    IPC --> LOCAL["Account-scoped local Library"]
    GW --> WALLET["Wallet and submission records"]
    GW --> API["aifetchserver Video API"]
    API --> PG["PostgreSQL jobs and media metadata"]
    PG --> WORKER["Leased video worker"]
    WORKER --> ADAPTER["Provider adapter"]
    ADAPTER --> PROVIDER["Video provider API"]
    WORKER --> STORE["Private object storage"]
    IPC -->|"Short-lived authorized GET"| STORE
```

| Repository | Existing starting points | Proposed changes |
| --- | --- | --- |
| `aiFetchly` | Authenticated routes, `AppPageShell`, validated IPC, first-party HTTP client, generated-image storage and protocol | Video and Media Library pages, typed IPC and client, local media catalog, durable downloads, source picker, playback protocol |
| `marketing` | Explicit Beego AI routes, first-party session and entitlement handling, wallet reservation and settlement | Video routes, quote and submission records, recoverable gateway-to-AI dispatch and settlement |
| `aifetchserver` | FastAPI, async SQLAlchemy and Alembic, `APISettingsService`, adapter registry, database-backed recovery leases | Video capabilities and adapter registry, durable job worker, input staging, asset delivery and cleanup |
| Deployment configuration | Plugin Hub's S3-compatible deployment configuration | Private media bucket and scoped credentials, independent capacity and cleanup settings, worker deployment and health checks |

Keep the existing media context boundaries. Generated chat images already live in the desktop's application-owned store. Media Library projects their metadata and ownership relationships. Video uses an independent server job and delivery contract. The desktop continues to reach hosted AI through the marketing gateway. [Desktop generated-image storage](../../src/service/AIChatGeneratedImageStorageService.ts) · [Marketing route registration](E:/project/aifetchly_project/marketing/routers/router.go:39) · [Server image adapter registry](E:/project/aifetchly_project/aifetchserver/aifetchserver/services/image_generation.py:48) · [Server lease precedent](E:/project/aifetchly_project/aifetchserver/aifetchserver/services/dynamic_tools/recovery.py:83) · [Deployment storage precedent](E:/project/aifetchly_project/aifetchly-helm/charts/aifetchly-app/values.yaml:561)

## 2. Guided brief and model capability contract

### 2.1 Desktop draft and provider inputs

Model the form as a structured `VideoBrief` with a `mode`, preset, user-authored scene or movement, camera movement, approved plan, aspect ratio, and duration. The image branch has a prepared image reference and the text branch has a scene description. The desktop uses localized starter templates to assemble an editable plan. Use a fixed center crop for the first release and show the same framing used to prepare the upload. The renderer holds an opaque handle for a selected file or a generated image. Electron main resolves that handle to an authorized source and prepares a bounded image with the existing image codec and signature validation.

Use deterministic composition for the first release. Presets seed the plan text. When the user edits the plan, mark the motion as custom and use the reviewed text as the authoritative scene and motion instructions. The aspect ratio, duration, and resolution used by the provider come from the structured controls displayed next to the plan. The server maps the brief into the adapter's validated request and can add model formatting required by the adapter. Preserve the brief and its normalized settings for revision. User-driven hosted text assistance can extend the draft stage through its own entitlement check and review. Video generation starts on explicit confirmation.

Revision starts from the prior brief and receives a new submission key when the user confirms. Its optional `parent_job_id` is owner-validated. Keep the referenced generated image ID, or the main-process-only path and original file fingerprint from the native picker, in the account's local draft and job mapping. Resolve and revalidate it before reuse. A cloud input ID has a short staging lifetime. If a file is missing, changed, or belongs to a different device, the form asks the user to select it again.

### 2.2 Capabilities and quote

Each public model ID maps internally to an enabled adapter and configured model. Publish a catalog revision and supported option tuples keyed by mode. Use an explicit list of accepted tuples in the first release. If the catalog grows, compatible parameter combinations can be represented as constraints while retaining the same validation semantics.

```json
{
  "catalog_revision": "catalog-example-1",
  "models": [
    {
      "model_id": "product-video",
      "modes": {
        "image_to_video": {
          "allowed_options": [
            { "aspect_ratio": "9:16", "duration_seconds": 5, "resolution": "720p" },
            { "aspect_ratio": "16:9", "duration_seconds": 5, "resolution": "720p" }
          ],
          "default_option_index": 0,
          "max_source_images": 1
        }
      }
    }
  ]
}
```

The example values illustrate the shape. Production values come from the chosen provider configuration. Expose supported source types and limits and any enforced language restrictions. The desktop picks a compatible default, keeps the model detail out of the guided path, and displays only valid choices. The server checks the tuple, source type and size, and enabled model at intake. Changing the selected source, approved brief, model, or output settings invalidates an existing quote.

Marketing issues a short-lived quote tied to the owner, normalized brief digest, source digest if present, catalog revision, model options, and price version. The quote contains amount and the existing wallet's display units. Generating after expiry or a relevant configuration change requires a fresh quote and confirmation. Retries of an existing accepted submission return that submission under its original quote. A published model ID stays stable across display label changes. Every admitted job stores the exact adapter, model/version, and setting identity used for that job.

## 3. HTTP and desktop IPC contracts

The public gateway prefix is `/api/ai/v1`. The desktop uses its existing first-party base URL and auth handling. Gateway-to-AI calls use a dedicated authenticated route set with verified gateway identity. The gateway derives the account from the session and forwards authenticated account and correlation data. The AI server checks account ownership on all job, input, and asset operations. [First-party HTTP client](../../src/modules/lib/httpclient.ts) · [Gateway identity dependency](E:/project/aifetchly_project/aifetchserver/aifetchserver/core/auth.py:531)

| Public route | Request and response |
| --- | --- |
| `GET /video-models` | List the catalog revision, available model modes, capabilities, and defaults. Hosted generation entitlement applies. |
| `POST /video-quotes` | Accept the approved brief and optional prepared source digest. Return `quote_id`, amount, display units, and `expires_at`. Hosted entitlement applies. |
| `POST /video-inputs` | Accept one bounded multipart image after the user confirms generation. Validate the digest, decoded type, dimensions, and size, then return an owner-scoped `input_id` and `expires_at`. Hosted entitlement applies. |
| `POST /video-jobs` | Accept `quote_id`, the approved brief and model options, and `input_id` for image mode. Require `Idempotency-Key`. Return `202` with a stable `job_id` and initial snapshot after durable acceptance by the gateway. |
| `GET /video-jobs` and `GET /video-jobs/{id}` | Return paginated history or a single job. Include public state, a stable reason code where applicable, dates, approved settings and brief, and optional `asset_id` and expiry. A request can filter by its owner-scoped submission key to recover a lost response. |
| `GET /media-assets` | List active cloud assets with cursor pagination, optional media kind, and metadata. |
| `POST /media-assets/{id}/access` | Authorize a short-lived preview, thumbnail, or file download and return a scoped read URL and expected metadata. |
| `DELETE /media-assets/{id}` | Authorize and record removal of a cloud copy. Repeated deletes of an owned asset succeed. Physical deletion is asynchronous. |

Create returns `409 idempotency_conflict` for a reused key with a different intent. The canonical intent includes the quote, brief, and prepared source digest declared in the request. Equivalent staged input references for the same digest can recover the same intent. For a new job, verify the declared digest against the staged object. After account authentication, resolve an existing key before checking current entitlement, quote lifetime, or staged input availability. The desktop's hosted submit channel stays gated and authenticated history can resolve existing submissions even after entitlement changes. Use structured codes such as `ai_disabled`, `model_option_unsupported`, `source_image_invalid`, `quote_expired`, `insufficient_balance`, `storage_capacity_reached`, `generation_failed`, and `asset_expired`. The renderer translates reason codes into localized guidance. Provider exception text and upstream IDs are for server diagnostics.

A job response projects storage availability separately from generation state. For example, `state=ready` can pair with `asset_availability=expired`. Keep API enums and timestamps typed and shared across the desktop boundaries. Scope lists and identifiers to the active account. Gateway job history uses its accepted submission records, including queued handoffs, with AI-side snapshots fetched in batches. The list remains usable during a brief AI server outage with the latest known status and a stale indicator where applicable.

Example image submission with the `Idempotency-Key` request header set to the persisted submission key.

```json
{
  "quote_id": "quote_example",
  "catalog_revision": "catalog-example-1",
  "model_id": "product-video",
  "input_id": "input_example",
  "source_sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "brief": {
    "mode": "image_to_video",
    "preset": "product_photo",
    "camera_movement": "slow_push_in",
    "approved_plan": "The camera moves slowly toward the bag. The bag stays centered against the original background."
  },
  "options": { "aspect_ratio": "9:16", "duration_seconds": 5, "resolution": "720p" }
}
```

Example status after the asset is committed.

```json
{
  "job_id": "job_example",
  "state": "ready",
  "asset_id": "asset_example",
  "asset_availability": "available",
  "ready_at": "2026-11-27T02:00:00Z",
  "expires_at": "2026-11-29T02:00:00Z"
}
```

Use `registerAiValidatedHandler` for capability, quote, input preparation and submission channels that initiate AI work. Check the hosted entitlement before parsing or work, and keep renderer channel allowlists in preload. Use validated authenticated channels for history, asset access, local saving, and exports so an entitled job already placed can be retrieved after an entitlement change. Use the standard IPC response envelope. Local data operations are delegated to Model and Module classes using the current account database path from `Token` and `USERSDBPATH`. TypeScript interfaces and functions follow repository type rules. [IPC validator and hosted gate](../../src/main-process/communication/_shared/registerValidatedHandler.ts) · [Preload](../../src/preload.ts)

## 4. Durable submission, dispatch, and billing

### 4.1 Gateway admission and wallet

1. Electron main persists the submission key, canonical intent, and local save preference for the active account when the user confirms. Record that create is about to be sent before sending it. An interruption before that point restores an editable draft for fresh confirmation. After that point, recover status by key and replay only the same intent while the original create remains valid. If the request expires while its outcome is unclear, the gateway resolves the key under the same admission lock and returns the existing job or a definitive expired intent before the UI offers a new attempt.
2. The gateway verifies entitlement, binds the approved quote, and inserts or reuses a submission record with a unique `(account_id, idempotency_key)` and a stable `job_id` and `query_id`. It reserves the quoted amount using that `query_id`. A durable admission state makes the process recoverable if it stops between writing a row and holding funds. Resolve an existing wallet reservation under the wallet lock before testing current available balance. The current reserve implementation checks available balance before the duplicate ledger insert, so an existing hold can otherwise make its own retry appear unaffordable. [Wallet reserve operation](E:/project/aifetchly_project/marketing/services/billing/service.go:557)
3. After acknowledgement of the hold, persist that the handoff is due and return `202`. A gateway worker delivers the accepted request and stable IDs to the AI server. Replays use the same IDs. Status calls can see a queued gateway record before the AI server has accepted it. The gateway retries this handoff only with its stable idempotency scope and records confirmed pre-dispatch rejections.
4. AI intake verifies the trusted context, validates the prepared input and options, and atomically creates or reuses the job and its storage reservation. Capacity or validation rejection ends the admission before any provider call. The gateway releases the hold after a definitive rejection.
5. A gateway reconciliation worker uses authenticated AI job states to settle the held amount after a durable `ready` result or release it after a terminal result without a delivered clip. Persist reconciliation work and use the wallet's idempotent settlement. Give active video holds explicit lifecycle rules so general reservation expiry and settlement jobs respect the video worker's deadlines. Record provider costs separately from the fixed customer price, including cost of unsuccessful jobs when the provider bills them.

At the deadline, the gateway can fail an admission locally if durable dispatch records establish that it never started handoff. If handoff might have occurred, the gateway calls an authenticated AI deadline-resolution operation. AI intake and deadline resolution serialize on the owner and job ID. Resolution returns an existing terminal result, fails an unfinished job at its deadline, or records a durable terminal marker when intake is missing. The marker fences any delayed intake. Until this outcome is known, keep an uncertain hold under reconciliation and alert on its age. This also covers an outage that outlasts the job deadline.

Use the existing wallet ledger and settle operations. The existing short-request worker can settle with the full reserve when cost data is briefly unavailable, and a periodic sweep releases reserves after its stale cutoff. Route video holds through the durable settlement path and exclude them from the generic sweep until their terminal state is known. A lost `202`, a temporarily unreachable AI server, or expiry of a signed URL keeps settlement pending. [Gateway billing implementation](E:/project/aifetchly_project/marketing/controllers/ai_billing_gateway.go:59) · [Wallet settlement worker](E:/project/aifetchly_project/marketing/services/billing/service.go:73) · [Stale reserve sweep](E:/project/aifetchly_project/marketing/services/billing/job_helpers.go:37)

### 4.2 AI job state and worker

```text
queued -> submitting -> generating -> finalizing -> ready
submitting -> finalizing (provider completed immediately)
submitting or generating -> reconciling -> generating or finalizing
any active state -> failed on definitive failure or deadline
```

| AI state | Meaning and recovery |
| --- | --- |
| `queued` | Validated job, storage reservation, and next work time are durable. A worker leases it with an account concurrency limit. |
| `submitting` | Persist the selected settings and dispatch intent, including a stable provider request key, before sending. The result can be accepted, completed, definitively rejected, or unknown. |
| `generating` | A provider reference has been recorded. A worker polls status with capped backoff, jitter, and provider rate limits. |
| `reconciling` | A submit or provider status is uncertain. Use a safe provider replay or reference lookup where available. Surface **Generating** or a checking message in the app. |
| `finalizing` | The provider output reference is known. Ingestion can retry independently against the same object keys and validated byte budget. |
| `ready` | The MP4 is playable and registered to an available asset, with a committed expiry. Any thumbnail is also registered. |
| `failed` | Rejection, terminal failure, or the configured job deadline prevented delivery. This state releases the customer hold after reconciliation. |

Use database leases with expiry and fenced state updates. Persist `next_run_at` so workers can release a lease while waiting for polls. Use one job deadline across gateway and AI intake. Check it before dispatch and before committing delivery. If provider acceptance cannot be established, hold the job in reconciliation until the configured deadline. At the deadline, mark a job with no committed output as failed and release the customer hold once the gateway can confirm that state. Late provider events can reconcile provider cost and clean up files. A late event cannot publish an asset for a failed job. Track and alert on past-due holds during connectivity or reconciliation failures.

Pin an admitted job to its configured provider. An uncertain submit retries only where the provider supports safe idempotency or a lookup that can determine acceptance. A provider with neither capability goes through bounded reconciliation. Submit recovery therefore depends on the documented guarantees of the specific adapter. The first release lets a user deliberately start a separate attempt after a failure. A duplicate desktop request resolves to the existing provider attempt and charge.

### 4.3 Suggested persistent records

| Record | Minimum fields and indexes |
| --- | --- |
| Gateway `video_submissions` | Account, idempotency key, canonical digest, job and query IDs, quote/hold identifiers, dispatch and settlement states, latest job snapshot, timestamps and deadline. Unique account/key and job/query IDs. Index state and due time for reconciliation. |
| Gateway `video_quotes` | Owner, digest, frozen price and options, catalog/price revisions, expires time. Bind the quote to at most one logical job on admission. |
| AI `video_jobs` | Account, job ID, approved brief and normalized options, provider setting/model version, phase, `next_run_at`, deadline, lease token/expiry, stable provider attempt key and opaque job reference, result/error category, optional parent job. Index owner/time and due work. Persist a minimal terminal intake marker for deadline resolution when a job never arrived. |
| AI `video_inputs` | Owner, opaque input ID, scoped object key, verified hash, bytes, MIME, dimensions, expiry, and attached job. Index expiry. |
| AI `media_assets` | Owner, asset ID, unique source video job, object and thumbnail keys, MIME, bytes, dimensions, duration, checksum, timestamps, expiry, availability/deletion state. Index owner/creation sort key and active expiry. |
| AI storage accounting | Global and per-account counters or reservations, reserved maximum and committed bytes by job and asset, idempotent conversion and release. Use a consistent lock order for shared and owner counters. |
| Desktop local records | Active-account submission mapping, download intent, managed video asset ID, relative file key, verified size/checksum, durable transfer state, and local deletion preference. Existing image records provide ID and source context. |

Operational logs use identifiers and normalized reason codes. Keep approved briefs and source references in private account-scoped data. Configure the job-history window independently of media TTL. Pre-submission uploads, expired records, and billing reconciliation evidence use distinct cleanup rules. Reserve and settlement evidence follows existing wallet policy for reconciliation and retention.

## 5. Provider compatibility and output ingestion

### 5.1 Adapter contract

Follow the typed image adapter registry and encrypted setting pattern with a dedicated video adapter. A setting declares its adapter key, credential reference, upstream model/version, allowed options, limits, and timeout/backoff settings. The worker depends on this contract rather than any provider payload.

```text
submit(spec, provider_request_key) -> Accepted(ref) | Completed(outputs)
                                      | Rejected(code) | AcceptanceUnknown(details)
get_status(ref)                    -> Pending(progress?) | Completed(outputs) | Failed(code)
open_output(ref)                   -> bounded stream and source metadata
lookup_by_client_ref(key)          -> optional, adapter-specific recovery support
```

The adapter translates local modes, fields, uploads, statuses, and provider errors. For photo animation it can upload the staged image through the provider's API or use a short-lived authorized read where supported. Providers that complete immediately return an output reference through the same finalization path. Store the raw upstream reference internally. Declare optional operations such as cancellation or callbacks as capabilities when they are implemented. Polling is the launch path. A future callback adapter would verify signatures and freshness, durably deduplicate events, and apply the same fenced job transitions as polling.

Runway's task endpoint can return expiring HTTPS URLs, Veo's long-running operation can return Cloud Storage object references, and Replicate predictions can be updated through polling or callbacks. These are representative API shapes for compatibility testing. Choose the launch provider after validating image-to-video quality, supported launch markets and languages, billing, and acceptance recovery. [Runway output format](https://docs.dev.runwayml.com/assets/outputs/) · [Veo operations](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/video/generate-videos-from-first-and-last-frames) · [Replicate webhooks](https://replicate.com/docs/topics/webhooks)

### 5.2 Import and playback quality

- The adapter opens provider-owned output references using the configured fetch strategy and valid destination rules. The import enforces byte, time, redirect, content type, and media validation limits. Apply server-side destination controls to URL-based adapters. Provider credentials and source or result URLs stay out of logs and renderer descriptors.
- Stream into private object storage under deterministic job-scoped keys, validating size, duration, dimensions, and the playback profile. Accept a playable MP4 with H.264 and AAC when audio is present. Prefer a provider whose output fits that profile. Allow bounded remux or transcoding only where specified and tested. Keep transient processing files subject to a separate limit. Store a small thumbnail where available and render a placeholder if extraction fails.
- Publish the asset record and job `ready` in one database transaction after confirming the required object and playback metadata. Reserve bounded space before dispatch and commit the actual usage with the same transaction. A failed publish retries with the same asset/object identity. Reconcile objects left by interrupted imports before releasing their accounted bytes.

## 6. Cloud storage and lifecycle

**Proposed media TTL** · 48 hours from `ready_at`. Persist `expires_at` per asset. A configuration change applies to new assets. Cloud byte budgets, per-job limits, input staging limits, and job/history deadlines come from deployment configuration. The first pilot sets explicit limits before accepting live traffic.

1. Before provider dispatch reserve up to the configured output maximum plus thumbnail size against both global and account output budgets. Account for reserved, available, and pending-deletion output bytes in those budgets. Bound source uploads under a separate staging budget and reap unused staging inputs. Size both pools and the cleanup allowance against total deployment capacity. A live job pins its validated source until terminal processing releases it. Deny admission when either output budget is full. The gateway releases the associated wallet hold.
2. Store one playable MP4 and a thumbnail per delivered job. Signed access is per owner and purpose, with a short validity bounded by the asset expiry. List and access calls check availability and expiry from the database, so new authorized reads stop on schedule even if cleanup runs later. An already open transfer may complete if the object remains readable. An interrupted transfer needs a new authorized read and can resume only while the asset is active.
3. Expiry or explicit cloud deletion tombstones the asset and enqueues idempotent deletion of its cloud objects. Reclaim bytes after storage confirms deletion or absence. An already minted URL can remain usable until its short TTL or object deletion. Clean up abandoned multipart uploads independently and sweep orphaned objects using a grace period that respects active workers. Keep available assets private and encrypted using the provider's deployment controls.
4. Keep the account's local copy playable after cloud expiry. The related job still shows the generation result and asset availability. A **Delete cloud copy** action affects the cloud object. Electron main retains the verified file association on this device.

At the illustrative load of 1,000 clips a day and 20 MB per clip, a 48-hour window holds about 40 GB of completed video. Budget separately for thumbnails, upload staging, reserved maximums, and delayed object deletion. Monitor ready and reserved bytes, delete backlog, egress, and capacity rejections. Use a dedicated bucket or equivalently isolated storage namespace and credentials. The bucket is private across all environments.

## 7. Desktop implementation design

### 7.1 Routes, pagination, and local images

Add authenticated Video and Media Library routes and include them in the shell's route coverage registry and workspace quick actions. Use the existing page shell, i18n, focus patterns, and responsive navigation. The Media Library main-process service projects generated chat image descriptors with stable IDs based on the originating message and image identity. Resolve them using the current account and existing image metadata. Treat missing local files as unavailable and avoid following untrusted filesystem paths. **Hide from Library** records a local visibility preference for that item. [Authenticated routes](../../src/views/router/authenticatedFeatureRoutes.ts) · [Shell routing](../../src/views/components/appShell/AppCenterRouteHost.vue) · [Image reference service](../../src/service/GeneratedImageReferenceService.ts)

Sort both sources using the original media creation time and a stable asset ID. Use the same sort key for the local and remote representation of a saved cloud video. The merged cursor records source positions, and the service merges ordered pages and deduplicates saved video IDs before returning a page. Images use their local catalog and filters can avoid irrelevant queries. Surface local results when cloud listing is temporarily unavailable and refresh the merged result when connectivity returns. Lookups of the authoritative asset status distinguish **Cloud copy expired** from a failed cloud list request.

### 7.2 Download lifecycle and playback

- Persist **Save videos to this device automatically** per active account and device. Track local submissions across restarts and capture eligibility on confirmation. Disabling cancels pending automatic intents and allows active transfers to finish. If an active transfer is then interrupted, retry is manual. Re-enabling applies to future confirmations. Manually requested transfers and completed local saves have their own lifecycle. Record a local suppression after removal to keep the removal effective across restarts.
- Main process opens signed downloads after ownership and current-account checks. It streams into a `.part` file under the account's Library root and enforces bounds and free-space checks. Verify expected bytes and checksum. Publish via atomic rename in the same directory and reconcile the file and catalog record on relaunch if the process exits between final rename and record update. An expired signed URL can be refreshed while the asset remains available. Restarting an interrupted transfer from zero is an acceptable initial implementation.
- Keep verified files in a persistent local directory, separate from disposable staging and cache. Store relative file keys in the account database and derive containment-checked paths in main. Low disk space or managed-library quota returns an actionable failure and preserves a valid existing file. **Save As** uses the native dialog and streams from the best available copy into a temporary file at the destination before completing the export.
- Expose one scoped Electron media protocol for playback using opaque asset IDs. Validate the active account and support byte ranges for seeking. The handler serves verified local bytes or proxies authorized bounded range requests in main. Add only the media scheme to renderer `media-src` and keep raw signed URLs in main. Use narrowly scoped access for thumbnails as well. Account switches close active previews and downloads and clear renderer state. [Renderer media policy](../../src/service/AppContentSecurityPolicy.ts) · [Existing image protocol registration](../../src/background.ts)

### 7.3 Status updates and localization

The Video page polls active jobs using bounded backoff and stops page polls when it unmounts. The account-scoped main process job checker tracks jobs with active download intent even when the page is closed. Reload job history on launch, on sign-in, or when the user revisits the page. Abort pending account-scoped operations when the account changes. Use the existing hosted entitlement presentation for generation and keep signed-in media access distinct. Add translations for all six locale files, including pluralization, wallet display, expiry timestamps, status, and error next actions. [Entitlement composable](../../src/views/utils/subscriptionEntitlement.ts)

## 8. Verification and rollout

| Area | Required verification | Requirements |
| --- | --- | --- |
| Form and capabilities | Vitest mounts the guided form and validates source selection, motion choices, crop preview, invalid combinations, quote refresh, and disabled or ineligible states. Cover locale keys and keyboard interactions. | VID-01–03, VID-11 |
| API, adapters, and worker | Fake-provider tests exercise durable acceptance, duplicate payload changes, crash after dispatch start, safely replayed and uncertain acceptance, worker lease takeover, result import retry, late events, and a second adapter shape. Pin one real provider and verify a pilot MP4. | VID-03–05, VID-12 |
| Gateway billing | Integration tests cover insufficient balance, retry after a hold has reduced the available balance, repeated dispatch, successful settlement once, failed-job release, storage rejection release, quote binding, reservation expiry protection, and deadline fencing when intake acknowledgement or the AI-side job is missing. Assert auth and account isolation across both hops. | VID-01, VID-03, VID-04, VID-06 |
| Storage and access | Test concurrent reservations at capacity, exact expiry boundaries with an injected clock, expired link renewal, owner isolation, manual deletion, cleanup retries, orphan handling, and byte release after deletion. | VID-05–07, VID-10 |
| Desktop media and revision | Component tests cover Library filters and dedup, old image visibility, device labels, offline access, expiry, retry, scoped removal, revision and confirm-again behavior. IPC and download tests cover corrupt/partial files, path containment, disk quota, relaunch, and account switch. | VID-05, VID-07–11 |
| Electron end-to-end | Generate from a local file and from a Library image using the fake provider. Relaunch while generating, inspect preview and seek, export, confirm automatic save, expire cloud access, and play the local clip offline. Verify native Save As behavior on supported platforms. | VID-01, VID-02, VID-04–11 |

Run `yarn test:components` and the relevant desktop Electron Playwright specs under `test/e2e/specs/`. Run gateway Go integration tests and the AI server's `uv run pytest` for migration, adapter, and worker paths. Use isolated storage in tests with an injected clock and a deterministic media fixture. Verify the pilot with one real provider and representative photos across the launch locales and formats. Confirm playback on the supported Windows and macOS desktop targets.

Deploy schema and backend capabilities before exposing Video in the desktop. Enable internal fake-provider traffic first, then an allowlisted pilot with cloud capacity limits, job/settlement alerting, and a tested cleanup worker. A capability flag can stop new generation while the artifact pipeline and read/cleanup endpoints continue serving accepted work. Monitor queued age, ambiguous submissions, ready rate, download completion, holding age, and storage lag before broadening the rollout. [Product rollout criteria](./ai-video-generation-prd.md#6-success-measures-and-rollout)

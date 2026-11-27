# AI video generation and Media Library product requirements

- **Status** · Proposed
- **Date** · 2026-11-27
- **Product** · AiFetchly desktop
- **Companion** · [Technical design](./ai-video-generation-technical-design.md)

## 1. Problem and outcome

A small business owner with a product photo should be able to make a short social video without learning video terminology, writing a model prompt, or choosing an AI vendor. The app should explain the intended shot and price before generation. The user should be able to do other work while it runs and find the result again in the Media Library.

Generated videos are larger than images and the cloud storage budget is limited. AiFetchly will use the cloud to finish and deliver a clip, with an initial **48-hour availability window**. The desktop can save clips into a persistent Library on the user's device. Existing generated chat images will appear there through their local records. The app will show where each file is available and when its cloud copy expires.

## 2. Users and initial scope

| User | Typical task | Desired result |
| --- | --- | --- |
| Small business owner | Animate a photo of a product for a social post | A short, downloadable video that keeps the product recognizable |
| Marketing teammate | Make a variation with gentler motion or a different shape | A new paid attempt whose proposed change and price are visible |
| Returning AiFetchly user | Find a generated image or video from an earlier session | A preview with the source and a clear indication of whether the file is available on this device or in the cloud |

The first release centers on **Animate a product photo** and supports one selected video provider. The architecture must support additional providers behind the same desktop API. **Start from an idea** and **Make a short social clip** are text-to-video entry points that can appear when the configured model and rollout support them. The first release can launch with the photo workflow alone.

The first release generates one short MP4 per purchase. Seekable playback, a persistent local save, a clear expiry, and one-click revision suggestions are part of the complete journey. A timeline editor, multiscene composition, cloud pinning, cross-device image sync, automatic social publishing, and chat-triggered video jobs are follow-on candidates.

## 3. Experience and navigation

Add **Video** and **Media Library** to the authenticated workspace navigation. Video owns the guided form and recent job activity. Media Library shows finished and available media. **Knowledge Library** remains the entry point for knowledge sources. Completed video jobs link directly to their corresponding media items. Existing chat images link back to the generating conversation when its source is available.

### 3.1 First generation

1. The user opens **Video** and selects **Animate a product photo**. A sample plan shows a short product reveal and explains what the user can change.
2. The user chooses a generated image from **Media Library** on the current device or selects a supported image file. The form shows which portion will fit the chosen framing before the user proceeds.
3. The app asks **What should move?** The first presets are **Slow zoom**, **Pan across**, and **Keep the camera still**. The user can describe a movement in their own words. With a still camera, the plan can describe a change to the subject or background, such as steam rising.
4. The user selects **Vertical** or **Landscape** from the shapes available for the chosen mode. The app offers a short, supported duration by default and exposes only valid combinations. It can suggest splitting a multi-scene idea into individual clips.
5. The app shows an editable **Video plan**, the source thumbnail, shape, duration, and price. Editing the plan controls how the shot moves. The shape and duration come from their dedicated controls. The user reviews the plan and confirms with **Generate video**. Preparing or editing the plan starts no paid video job.
6. The job shows **Queued**, **Generating**, or **Preparing video** until the output is in a playable form. The user can switch pages or close the app. Returning restores accepted job status. If the app closed before sending the job request, the recovered draft asks the user to confirm again. A pending job without reliable progress shows its stage.
7. The ready job opens a seekable preview and offers **Save to this device** and **Save As**. It displays the expiry time until there is a verified local copy or the cloud copy expires.

An example plan using a coffee bag photo would read, “A short vertical clip. The camera moves slowly toward the bag, which stays centered against the original background.” The app translates the reviewed description into provider inputs and preserves the user's chosen settings. The first supported photo preset uses one shot and gentle motion. [Provider guidance on short scenes and motion prompts](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/video/best-practice)

### 3.2 Make a revision

After preview, offer **Less motion**, **Keep the camera still**, and **Edit description**. These actions create an editable draft linked to the previous job. They preserve the original video and reuse the source image when it is still available locally. If the source is missing, ask the user to select it again. The draft shows the current price and requires a fresh **Generate video** action. Repeating the same submission because of a network error returns the original job and charge.

### 3.3 Browse and save media

Media Library presents a thumbnail grid sorted by newest first with **All**, **Images**, and **Videos** filters. Cards show media type, creation date, and location or availability. The detail view offers preview, access to the generating chat or job where possible, and save actions. The Library indexes application-owned generated chat images on the current device. It also lists available cloud videos for the signed-in account and locally saved videos on the current device. A video with both copies appears once.

| Condition | Library or job detail | Available action |
| --- | --- | --- |
| Cloud video is ready | **Available until** with the local date and time | Preview, **Save to this device**, **Save As** |
| Download in progress | **Saving to this device** with progress when available | Continue browsing and return later |
| Verified local copy exists | **Saved on this device** | Play locally, **Save As**, **Remove from this device** |
| Existing generated chat image is local | **On this device** | Preview, open chat, **Save As**, **Hide from Library** |
| Cloud copy expired and no local copy exists | **Cloud copy expired** in job history | Open the brief or make a revision |
| Local copy is unavailable and cloud copy remains | **Local copy unavailable** with cloud availability | Save to this device again |
| Network is offline | Show locally available media and report that cloud status needs a connection | Play or export accessible local files |

**Save to this device** keeps a managed copy in the Library. **Save As** writes a separate export to a destination selected by the user. **Remove from this device** removes the managed video on the current device. **Delete cloud copy** removes cloud availability for the account and keeps completed local downloads usable. **Hide from Library** for a chat image keeps it accessible in its source conversation. The app states the scope of each removal before applying it.

### 3.4 Automatic local saving and expiry

Offer an account- and device-specific **Save videos to this device automatically** setting, off until the user enables it. Apply it to ready videos from jobs confirmed on that device after opt-in. Let the user choose which additional cloud items to save manually. While the signed-in app is running, it downloads eligible videos in the background. At the next launch it retries interrupted transfers for eligible clips still available in the cloud. Turning off automatic saving cancels pending automatic downloads and lets an active transfer finish. Enabling it again applies to future confirmations. Download failure leaves a visible manual retry action.

Show the available cloud deadline before the user relies on cloud access. Count the 48 hours from the moment the file becomes ready. An open download can finish if the connection and file remain available. A failed or interrupted download can retry while the cloud copy is still available. Expired items leave the cloud gallery and keep their job-history entry for the configured history period. Local saves keep playing after cloud expiry. When a file is unavailable in both places, job history explains the reason. The desktop applies a configurable limit to managed video storage and prompts the user to free space or use **Save As** when needed. A managed copy remains until the user removes it or its file becomes unavailable on the device.

## 4. Functional requirements

| ID | Requirement | Acceptance evidence |
| --- | --- | --- |
| VID-01 | Provide authenticated Video and Media Library destinations and expose hosted generation availability before form submission. | Eligible users can enter both pages. Ineligible users get a generation availability message and can still access media they own while signed in. |
| VID-02 | Provide the photo-first guided workflow, including selection from a local file or a generated chat image, crop preview, motion presets, and an editable plan. | A user can produce a valid video brief without entering a model prompt or choosing a vendor. |
| VID-03 | Drive supported options from the server capabilities and show the price for the current approved brief before accepting generation. | Unsupported combinations and stale prices return actionable feedback before provider dispatch. A changed price requires approval. |
| VID-04 | Start one durable job per confirmed request and restore activity after app relaunch. | A lost response, duplicate click, or auth refresh can recover the same job. A worker or desktop restart preserves the job and prevents duplicate charges. |
| VID-05 | Show real job stages, browse completed outputs, and enable seekable preview and export. | A ready job opens a playable MP4 in the Library. **Save As** creates a valid file when a destination is selected. |
| VID-06 | Display cloud expiry and enforce the configured global and per-account limits for video output storage, with a separate capacity limit for temporary inputs. | The proposed default is 48 hours after readiness. Capacity rejection occurs before generation at the provider. Access checks restrict each asset to its owner. |
| VID-07 | Support persistent local saving, opt-in automatic downloads, recovery after interruption, and local playback after cloud expiry. | The file enters the local Library only after transfer verification. Simulated expiry, app restart, and offline playback preserve a verified copy. |
| VID-08 | Include existing generated chat images and downloadable videos in one Library, with explicit storage location and no duplicate cards for a saved cloud video. | Existing images remain viewable without upload. The Library handles absent files, missing source links, and offline data gracefully. |
| VID-09 | Offer reversible drafts for revision and keep original results available according to their normal storage policy. | Preset revision updates the draft. The user can inspect the change and confirm a new priced job. |
| VID-10 | Enforce clear removal scope and let the user recover from a failed request, failed download, or expired asset. | Deleting a cloud copy and removing a local copy affect the indicated location. Failed network and storage states expose an appropriate next action. |
| VID-11 | Localize the feature in English, Chinese, Spanish, French, German, and Japanese. | Navigation, motion presets, status, access messages, price, and expiry display correctly across all six locales. Keyboard users can complete the same flow. |
| VID-12 | Offer a stable desktop flow across configured providers and surface comparable statuses. | One real provider and a deterministic test provider use the same desktop contract. A second real provider can integrate with server-side configuration and an adapter for an existing workflow. |

## 5. Entitlement, pricing, and failures

- Generation uses the existing hosted-AI entitlement. Account and billing eligibility are checked again on the gateway. The libraries' signed-in read, playback, and export actions remain available to the owner while copies are available, including when the account can no longer start a new generation.
- The proposed first-release price is a fixed quote for the approved model and options. The gateway holds that amount and charges it once when the clip is ready. A job that ends without delivering a playable clip releases the user hold. The platform accounts for any upstream cost separately.
- An input problem should name what the user can change, such as source image type, framing, or supported duration. Insufficient balance should show the price and the existing path to manage balance. Storage capacity issues should explain when the user may try again or how to free account capacity.
- After a temporary disconnect, tell users the app is checking the existing job. Offer another priced attempt only as a separate, explicit submission. A failed local download never requires the user to generate again while the cloud clip exists.
- Keep generation statuses and asset availability separate. Expiring a delivered video changes availability. Its successful generation and charge stay in job history.

## 6. Success measures and rollout

Measure the percentage of first-time users who start a guide and reach a playable first clip, median time from confirmed submission to readiness, and the percentage of ready videos saved locally before expiry. Track guided revision rate, provider completion rate, failure reasons, and expiry before first preview or local save. Measure cloud bytes, egress, and capacity rejections to tune the storage window. Analytics use event types, timings, and outcome codes. Prompts, images, and signed file links stay outside analytics.

| Stage | Readiness criteria |
| --- | --- |
| Internal end-to-end | A fake provider can complete a job, survive retries and restarts, produce one charge, and deliver a clip through the Library. Expiry, ownership, local saving, and download failure scenarios are exercised. |
| Limited pilot | One real provider completes the product-photo journey with a small group of users. Confirm usable first clips, reliable playback, wallet reconciliation, and operation within their configured cloud budget. |
| General release | Enable the flow for eligible accounts after the pilot meets agreed quality and storage targets. Add text-to-video entry points as the provider coverage and first-run experience are validated. |

## 7. Proposed release defaults

Use 48 hours of cloud availability and track the proportion of users who miss the deadline before changing it. The initial provider, storage limits, prices, pilot threshold values, and job-history period require deployment configuration. Validate those choices with real pilot traffic and representative product photos. The technical design defines where to configure each value and what behavior to test. [Technical design](./ai-video-generation-technical-design.md)

# Software Requirements & Modular Architecture Specification
**Project Name:** Magpie (Personal Free-Item Discovery & Pickup Coordinator)  
**Target User:** Single-user personal tool (**London, United Kingdom**)  
**Operating Budget Constraint:** Strictly **£0/month** (hard cost ceiling)  
**Architecture Principle:** **100% pluggable, swappable modules** behind stable contracts so any platform connector, AI model, notification channel, or scheduling backend can be ripped out and replaced independently.  
**Interactive Overview:** Want the quick tour instead of reading all 436 lines? Open [magpie_quest_map.html](magpie_quest_map.html) in a browser.

---

## 1. Product Vision & Scope

### 1.1 Problem Statement
Finding specific free items in London—ranging from everyday household essentials (e.g., clean pillows) to technical replacement parts (e.g., a compatible laptop LCD panel harvested from a free broken donor laptop)—requires constantly monitoring fast-moving, fragmented giveaway platforms. Good London freebies are claimed within minutes, listings are often vague or lack exact locations, scam/courier-fee fraud is common, and givers frequently ghost.

### 1.2 Solution Overview
A personal, always-on assistant that:
1. Accepts plain-English item requests and uses AI to expand them into editable search, haulage, and compatibility criteria.
2. Continuously scans multiple London/UK freebie platforms through isolated, pluggable platform connectors.
3. Evaluates candidate listings (text + photos) for condition and donor-device compatibility, assigning a structured verdict with numeric confidence and deterministic routing thresholds, and asking clarifying questions when specs are missing.
4. Executes **capability-gated outreach**: automatically sends initial claims where a connector supports programmatic messaging, or immediately fires a push alert with a pre-drafted message and 1-tap deep-link where a connector is read-only.
5. Enforces programmatic privacy, anti-scam, and prompt-injection guardrails on every exchange.
6. Keeps searching and pursuing parallel leads until the user explicitly confirms pickup—at which point (after a cancellable undo grace window) the item is closed, active automated threads are politely cancelled, and manually handled threads are flagged for user cancellation.

### 1.3 Scope Boundaries

| Dimension | In Scope | Out of Scope (v1) |
|---|---|---|
| **Users** | Single personal user | Multi-tenant accounts, SaaS auth, billing, enterprise GDPR compliance pipelines |
| **Listing Types** | Strictly **£0 / Free** listings, including **"free for parts / broken"** donor electronics | Negotiating paid listings down to free; automated purchasing |
| **Geography** | **London, United Kingdom** (Greater London boroughs/outcodes, London Freegle groups, TfL/cycling/walking transport realities) | International localization |
| **Platforms** | **Phase 1:** Trash Nothing (Freecycle/Freegle), Gumtree (Freebies), Craigslist (London Free) · **Phase 3:** Olio (high London density), Facebook Marketplace (Free), Nextdoor (Free Finds) | Auction sites (eBay), paid classifieds |
| **Cost** | Strictly **£0/month** via Local Always-On Host + Cloudflare Free Tier | Paid APIs, paid hosting, paid proxy networks, multi-host cloud DB sync |

---

## 2. Modular Architecture & Pluggable Contracts

Every external integration and core capability sits behind a strict interface contract in `packages/contracts`. Core orchestration logic must never contain platform-specific, LLM-specific, or notification-specific code.

```mermaid
flowchart TD
    UI["Mobile-Friendly Web UI (Cloudflare Pages)"] -->|Cloudflare Tunnel + Access| API["Core Engine & Orchestrator (Local Host)"]
    Notify["Notification Adapter (ntfy / Telegram / Push)"] <-->|"POST /api/actions (Bearer HMAC, Access Bypass)"| API

    API --> Intake["AI Intake & Spec Expander"]
    API --> Store["IStorageProvider (Local SQLite WAL)"]
    API --> Avail["IAvailabilityProvider (Europe/London + London Centroids)"]

    API --> Match1["Stage 1: Deterministic Filter & Worker-Thread Dedup"]
    Match1 --> Match2["Stage 2: Multimodal AI Matcher"]
    Match2 --> Agent["Capability-Gated Outreach & Guardrail Engine"]

    Intake --> AIHub["Pluggable AI Provider Router"]
    Match2 --> AIHub
    Agent --> AIHub

    AIHub --> OpenCodeAI["OpenCode Adapter (Isolated Zero-Tool/Zero-MCP)"]
    AIHub --> CloudAI["Direct Free-Tier HTTP AI Adapter (Vision / Text)"]
    AIHub --> LocalAI["Local Ollama Adapter (Phase 3)"]

    API --> ConnBus["Connector Registry / Bus"]
    ConnBus --> C0["Mock Connector (Phase 0)"]
    ConnBus --> C1["Trash Nothing Connector (P1 Discovery)"]
    ConnBus --> C2["Gumtree Connector (P1 Discovery)"]
    ConnBus --> C3["Craigslist London Connector (P1 Discovery + IMAP/SMTP Relay)"]
    ConnBus --> C4["Olio / FB Marketplace / Nextdoor (Phase 3)"]
```

### 2.1 Execution & Fault-Isolation Model
- **Standard Plugins (In-Process with Hard Boundaries):** Connectors, AI adapters, notifiers, and availability providers run in-process inside the Node.js workspace monorepo behind typed try/catch boundaries, strict per-call timeouts, and per-connector circuit breakers (`Healthy` → `Degraded` / `AuthRequired` / `Disabled`). Health-status mapping: `ok → Healthy`, `degraded | rate_limited → Degraded`, `auth_expired | challenge_required → AuthRequired`, and manual/config disable → `Disabled`. A failing connector must never halt other connectors.
- **CPU-Heavy Work (`worker_threads`):** HTML parsing, text normalization, and perceptual image hashing execute in Node.js `worker_threads` so heavy London scan bursts never stall the main event loop.
- **Browser-Session Connectors (Child Process — Phase 3):** Any connector requiring headless browser automation (e.g., for session/checkpoint-gated platforms) runs in an isolated child process so crashes or memory spikes cannot take down the Core Engine.

### 2.2 Pluggable Module Contracts

Each module must be independently testable, enabled/disabled/reordered via a single declarative configuration file (**`config/plugins.config.yaml`**), and replaceable without altering `packages/core`.

#### 1. Platform Connector (`IPlatformConnector`)
Each platform is implemented as an isolated plugin declaring its exact capabilities honestly.
- **Declared Capabilities:**
  - `supportsSearch: boolean`
  - `supportsStreaming: boolean`
  - `supportsMessaging: boolean`
  - `messagingTransport: 'api' | 'email-relay' | 'browser-session' | 'none'`
  - `supportsImageFetch: boolean`
  - `supportsThreadPolling: boolean`
  - `rateLimitPolicy: { maxRequestsPerWindow: number; windowSeconds: number; minPollIntervalSeconds: number }`
- **Standard Operations:**
  - `healthCheck()` → Returns `{ status: 'ok' | 'auth_expired' | 'challenge_required' | 'rate_limited' | 'degraded', lastSyncAt, rateLimitRemaining?, detail? }`.
  - `refreshAuth()` / `getAuthInstructions()` → Refreshes session tokens where supported, or surfaces actionable re-authentication instructions (cookie refresh, 2FA, or checkpoint resolution) to the UI and notification channel.
  - `discoverListings(querySpec, location, sinceCursor)` → Returns normalized `RawListing[]` + updated cursor.
  - `getListingDetails(externalId)` → Fetches full description, photos, approximate location, and availability status.
  - `sendMessage(externalListingId, threadId?, messageText, idempotencyKey)` → Initiates or replies to a thread using a caller-supplied **`idempotencyKey`** to prevent duplicate claims on retries/restarts; returns `{ externalThreadId, externalMessageId }`. Throws `UNSUPPORTED_CAPABILITY` if `supportsMessaging === false`.
  - `pollConversations(sinceCursor)` → Fetches incoming giver replies (API threads or IMAP email-relay replies) and listing status changes (e.g., marked "Taken" / deleted).
- **Email-Relay Transport Infrastructure (Craigslist London):**
  - Uses a **dedicated £0 personal mailbox** (e.g., a dedicated Gmail account via App Password over **IMAP + SMTP**, or Cloudflare Email Routing inbound + free SMTP relay outbound) configured in the encrypted credential store—never the user's primary inbox.
  - `pollConversations` scans both `INBOX` and `Spam/Junk` and correlates replies via `Message-ID`, `In-Reply-To`, `References`, and Craigslist's masked reply-to address.
  - *SMTP Idempotency Caveat:* Because SMTP has no server-side idempotency key, `sendMessage` checks `messages.findByIdempotencyKey` and records a `sending` row before SMTP dispatch so local retries do not double-send (though a mid-flight network drop after SMTP `DATA` can still produce a rare retry ambiguity, surfaced as `SEND_AMBIGUOUS` rather than silently retried).
- **Standardized Error Taxonomy:** Every connector maps failures to canonical error codes: `AUTH_EXPIRED`, `CHALLENGE_REQUIRED` (CAPTCHA/2FA/checkpoint), `RATE_LIMITED`, `LISTING_GONE`, `UNSUPPORTED_CAPABILITY`, `SCHEMA_DRIFT`, `SEND_AMBIGUOUS`, `TRANSIENT_NETWORK`.
- **Capability-Gated Fallback (Day 1 Requirement):** When `supportsMessaging === false` (e.g., Trash Nothing's official v1.4 OpenAPI, which is strictly read-only) or messaging is degraded, the orchestrator automatically routes matching leads to **`ManualOutreachPending`** (instant push alert + pre-drafted claim message + 1-tap deep-link to the listing).

#### 2. AI Provider Router (`IAIProvider`)
- **Pluggable from Day One:** All AI features (intake expansion, Stage-2 multimodal matching, outreach drafting, clarifying questions) call only `IAIProvider`—never a vendor SDK or CLI directly.
- **Task- & Capability-Aware Routing:** The router routes by task class (`intake`, `stage2_match_vision`, `stage2_match_text`, `outreach`) with configurable priority chains and strict capability matching.
  - **No Silent Vision Degradation:** `stage2_match_vision` (listings with photos) may **only** fail over to providers declaring `supportsVision === true` (e.g., Gemini Free Tier, vision-capable OpenRouter free models, or spike-verified OpenCode). Text-only providers (e.g., Groq text models) are eligible only for `intake`, `outreach`, or `stage2_match_text`. If all vision-capable providers hit quota, the vision queue pauses rather than silently degrading to text-only.
- **Adapters:**
  - **`OpenCodeAdapter` (Dual-Mode — Phase 1 Candidate, Gated on Phase 0 Spike):** Connects via local `opencode serve` HTTP API/SDK when available and falls back to `opencode run` CLI. **Mandatory isolation rules:** disabling built-in tools in an agent profile alone is *not* enough because OpenCode inherits project `opencode.jsonc` (e.g., Repowise MCP), global `~/.config/opencode/`, plugins, and skills. The adapter must execute from an **isolated empty working directory with explicit zero-tool, zero-MCP, zero-plugin, zero-skill config overrides**, and explicitly delete/purge ephemeral sessions containing untrusted listing/giver text after each call. Phase 0 spike must verify this full isolation, `serve` vs `run` parity, token overhead (vs. the ~3.4k default system prompt), ~20 hostile-prompt JSON parse rate, and `--file` image verdicts.
  - **`FreeHttpAIAdapter` (Direct Free-Tier Cloud HTTP — Phase 1 Failover or Default):** Lightweight stateless HTTP adapter (e.g., Gemini Free Tier for vision+text; Groq / OpenRouter free models per capability flag) with native JSON schema output and minimal prompt overhead.
  - **`OllamaAdapter` (Local Fallback — Phase 3):** Local model fallback for hosts with sufficient RAM/CPU/GPU.
- **Capabilities:** `supportsVision`, `supportsNativeJsonSchema`, `dailyQuotaLimit`, `requestsPerMinuteLimit`.
- **Operations:** `completeText(prompt, schema?)`, `analyzeMultimodal(prompt, imageInputs[], schema?)`.
- **Quota Exhaustion & Cloud Data Policy:** Track calls/tokens per provider and hard-cap at 80–90% of configured free-tier limits. On cap hit, fail over to the next capability-compatible provider in `config/plugins.config.yaml`; if none remain, **pause that task queue** (preserving Stage-1 survivors) and send a single low-noise quota alert until reset. *Privacy note:* public listing text and thumbnails sent to cloud free-tier APIs are subject to those providers' free-tier data retention terms; Magpie never sends private user PII (full address, surname, phone, credentials) in Stage-2 matching calls.

#### 3. Notification Channel (`INotificationProvider`)
- **Operations:** `sendAlert(event, actions[])` (outbound dispatch) + Core API action endpoint **`POST /api/actions`** (inbound HMAC-verified callback handler routed into the orchestrator).
- **v1 Default Implementation (`ntfy`):**
  - **Phase 1 Default Mode — Public `ntfy.sh` with Redacted Payloads:** Uses a high-entropy random topic and sends **redacted summaries only** (e.g., *"Magpie: Draft reply ready for ThinkPad screen"* + deep-link into the Cloudflare-Access-protected Web UI), so pickup addresses, times, and giver details never transit a public pub/sub service.
  - **Optional Self-Hosted `ntfy` Mode:** Runs `ntfy` locally on a **separate Cloudflare Tunnel hostname** (e.g., `ntfy.<domain>`) protected by `ntfy`'s own built-in token/user auth (bypassing Cloudflare Access entirely, since the `ntfy` mobile app cannot complete an interactive Cloudflare Access OTP login).
  - Supports `view` deep-links into the Web UI (e.g., **Edit** draft, open lead/listing) and optional Bearer HMAC-signed `http` quick-action buttons (**Approve & Send**, **Skip Lead**, **Confirm Picked Up**, **Undo**, **Fell Through**).
- **Hygiene Controls:** Notification deduplication (suppress repeated alerts for the same event/connector error) and configurable quiet hours with explicit category bypasses: urgent active-pickup escalations always bypass quiet hours, and time-critical claim alerts (`ManualOutreachPending` deep-links and `MATCH_HIGH` draft approvals) are configurable to bypass quiet hours (enabled by default so fast London freebies aren't missed).
- **Swappable Alternatives (Phase 3):** Telegram Bot, Discord Bot, Web Push.

#### 4. Availability & Travel Provider (`IAvailabilityProvider`)
- **Operations:** `getAvailableWindows(dateRange, estimatedTravelMinutes)`, `estimateTravel(originProfile, listingLocation, haulageRequirement)`.
- **Timezone & DST Rule:** All recurring weekly pickup windows are stored as **`Europe/London` wall-clock times** (`dayOfWeek`, `startHHMM`, `endHHMM`, `tz: 'Europe/London'`) and resolved dynamically against UK GMT/BST transitions—never fixed UTC offsets.
- **Window & Buffer Semantics:** Weekly availability windows represent **"when I am free to leave home and return"**. `getAvailableWindows` automatically subtracts **`2 × estimatedTravelMinutes + 15 min handoff buffer`** so every proposed arrival slot fits cleanly door-to-door. Trip-chaining multiple pickups into a single outing is explicitly out of scope for v1.
- **London Location & Travel Pipeline (`weekly-rules` — Phase 1):**
  - **Disambiguated London Geocoding:** Resolves listing locations in priority order: (1) platform `location_id` / coordinates if provided, (2) UK outcode via `postcodes.io/outcodes/:outcode` (cached locally), (3) bundled static **Greater London borough & neighbourhood → outcode/centroid lookup table**, and (4) `postcodes.io/places` **filtered strictly to `region === 'London'` / Greater London bounding box** (so `"Clapham"` never resolves to Lancashire `LA2` or Bedfordshire `MK41`).
  - **Phase 1 Travel-Time Heuristic & Borderline Margin:** Computes haversine distance between origin outcode centroid and resolved London centroid × London mode speed/detour heuristic (`Walk`: 3 mph; `Cycle`: 9 mph; `Bus/Tube/Overground`: 10 mph + 12 min flat station/wait buffer; `Car`: 12 mph + 10 min parking buffer) plus haulage feasibility (*fits in backpack*, *Tube-portable*, *car/trolley required*). Because straight-line heuristics can overestimate fast cross-London Tube/Overground journeys, Stage 1 applies a configurable **borderline-pass margin (default `+25%` above the max travel-time cap)** and tags borderline survivors with `travelBorderline: true` for UI visibility until Phase 3's optional free **TfL Unified API** live transit-time adapter.
- **Future Swappable Implementations (Phase 3):** Google Calendar / CalDAV sync and free **TfL Unified API** transit-time lookup behind the same interface.

#### 5. Storage & Queue (`IStorageProvider`)
- **Single Authoritative Store:** Local **SQLite (WAL mode)** is the sole source of truth for Magpie (no cloud DB replication or split-brain sync).
- **Explicit Core Operations:**
  - `wantedItems`: create, update, list, get, setStatus, adjustCollectedCount.
  - `listings`: upsertByExternalId, findDedupCandidates, mergeDuplicate, unmergeDuplicate, expireImageCache.
  - `leads`: create, transitionState (with optimistic concurrency + `priorState` capture), listActiveByItem, setAiPaused.
  - `messages`: appendWithIdempotencyKey, markSendStatus (`sending` | `sent` | `ambiguous` | `failed`), findByIdempotencyKey, listByLead.
  - `actionTokens`: `create(tokenHash, payload, expiresAt)` and `consumeAtomic(tokenHash, now)` (single atomic SQLite `UPDATE ... WHERE consumed_at IS NULL AND expires_at > ?` enforcing strict single-use).
  - `jobs`: enqueue (immediate or `runAt` delayed), claimNext, ack, failWithBackoff, cancelByKey (used for the Confirm Picked Up undo window and stale-lead timers).
  - `quota`: recordUsage, getWindowUsage.
  - `auditLogs`: append, query, purgeTerminalOlderThan (strictly excludes active items and non-terminal leads).

---

## 3. Functional Requirements

### FR-1: AI-Assisted Wanted Item Intake & Management
1. **Plain-English Entry:** User enters a natural-language request (e.g., *"Replacement LCD screen for my ThinkPad T480"* or *"Clean firm bed pillow"*).
2. **AI Spec Expansion:** The intake module drafts a structured `WantedItem` profile for user review/editing before activation:
   - **Title & Category** (e.g., `Electronics / Parts`, `Household / Bedding`).
   - **Inclusion Keywords & Synonyms** (e.g., `ThinkPad T480`, `T480 broken`, `14 inch 30-pin eDP`, `N140HCE`).
   - **Suggested Donor-Compatible Devices** *(for parts)*: AI-proposed candidate donor models/part numbers, explicitly marked **`unverified` until approved by the user** during intake (preventing hallucinated compatibility claims).
   - **Exclusion Keywords** (e.g., `cracked screen`, `display smashed`, `cushion cover only`, `stained`).
   - **Condition & Hygiene Rules** (e.g., *"Screen must have no cracks/dead lines; motherboard/battery/keyboard damage is fine"* or *"Must appear clean, stain-free"*).
   - **Quantity Needed:** Default `1` (tracks `quantityCollected` vs `quantityNeeded`).
   - **London Pickup & Haulage Constraints:** Overrideable max travel time, transport mode (`Walk`, `Cycle`, `Bus/Tube/Overground`, `Car`), and carry/haulage constraint (*fits in backpack*, *Tube-portable*, *car required*).
   - **Autonomy Mode:** Defaults to `Semi-Auto`; overrideable per item (`Draft-Only`, `Semi-Auto`; `Full Autopilot` in Phase 3).
3. **Override Precedence & Management:** Per-item overrides (autonomy, travel cap, transport/haulage, quiet hours) always take precedence over global profile defaults. User can edit any field, pause/resume searches, or **archive** items at any time.

### FR-2: Continuous Discovery & London-Safe Deduplication
1. **Continuous Polling / Ingestion:** Active wanted items trigger scheduled scans across all enabled connectors respecting per-connector polling intervals and rate limits.
2. **Normalized Listing Schema:** Every connector maps raw platform data into a unified `Listing` model (`platform`, `externalId`, `url`, `title`, `description`, `price`, `isFree`, `photos[]`, `approximateLocation`, `locationPrecision: 'exact' | 'outcode' | 'borough' | 'unknown'`, `estimatedDistanceMiles?`, `estimatedTravelMinutes?`, `travelBorderline?`, `postedAt`, `giverHandle?`, `status`).
3. **Imprecise Pre-Contact Locations & Unknown-Location Budget Guard:** Because UK platforms rarely expose exact addresses pre-contact, Stage 1 uses the disambiguated London geocoder when an area/outcode is present. Listings with `locationPrecision: 'unknown'` pass Stage 1 **only if they match a strong inclusion keyword AND remain within a configurable unknown-location cap: max 20 leads/day per item in Phase 1 (Stage-1-only), transitioning to max 20% of daily Stage-2 AI quota from Phase 2 onward**, preventing dense London location-less listings from starving located matches.
4. **London-Tuned Cross-Platform Deduplication:** Because dense London areas (especially end-of-month flat clearances) produce genuinely distinct listings with similar titles streets apart, automatic cross-platform merging requires **high-confidence composite evidence** (perceptual image hash match computed in `worker_threads`, *or* near-identical description/giver handle + area + time window) using explicit configurable thresholds. Every merged duplicate can be **inspected and unmerged/split** in the UI.

### FR-3: Two-Stage Matching & Multimodal Verification
To keep AI usage strictly within £0 free tiers under London listing volume, matching runs in two sequential stages:

1. **Stage 1 — Fast Deterministic Filter (Zero AI Cost):**
   - Strictly `price == 0` / tagged Free.
   - Within configured London travel-time cap including the configurable Phase 1 borderline-pass margin (default `+25%`, flagged `travelBorderline: true`), or `locationPrecision == 'unknown'` within the strong-keyword + unknown-location cap (max 20/day per item in Phase 1; 20% of daily Stage-2 quota from Phase 2).
   - Not previously seen/rejected or confirmed cross-platform duplicate.
   - Passes broad keyword/category inclusion check (including user-approved donor device names) and does not hit hard exclusion filters.
2. **Stage 2 — Multimodal AI Evaluation (Text + Photos):**
   - Only Stage-1 survivors are sent to a capability-compatible AI Provider (`supportsVision: true` whenever photos exist).
   - **Honest Vision Boundaries:** Thumbnails catch gross defects (wrong item, visibly smashed screen, heavy damage) but cannot reliably verify hairline cracks, subtle stains, or smoke/pet-free odour; whenever visual or spec certainty is incomplete, Stage 2 must return `MATCH_UNCERTAIN` with a clarifying question rather than `MATCH_HIGH`.
   - **Structured Output & Deterministic Confidence Decision Rule:**
     - Output fields: `verdict` (`MATCH_HIGH` | `MATCH_UNCERTAIN` | `NO_MATCH`), numeric **`confidence` (`0.0–1.0`)**, `reasoning`, `clarifyingQuestions[]`.
     - **Configurable Routing Thresholds (enforced in code, never left to LLM judgment alone):**
       - `verdict == 'MATCH_HIGH'` **and** `confidence >= 0.75` (`minAutoClaimConfidence`) → eligible for auto-claim in `Semi-Auto`.
       - `verdict == 'MATCH_HIGH'` with `0.45 <= confidence < 0.75` → automatically **demoted** to `MATCH_UNCERTAIN` (sends clarifying question / routes to review).
       - `verdict == 'MATCH_UNCERTAIN'` with `confidence >= 0.45` → proceed as `MATCH_UNCERTAIN`.
       - Any result with `confidence < 0.45` or `verdict == 'NO_MATCH'` → discard with logged reasoning.

### FR-4: Capability-Gated Outreach, Pickup Coordination & Autonomy Modes
1. **Capability-Gated Dispatch (Day 1 Rule):**
   - **When `connector.supportsMessaging === true`** (e.g., `mock`, `craigslist` IMAP/SMTP email-relay, and future messaging-enabled connectors): execute the item's configured autonomy mode below.
   - **When `connector.supportsMessaging === false`** (e.g., `trash-nothing` read-only API, `gumtree` prior to session spike) or messaging is `Degraded`: transition lead to `ManualOutreachPending` (`isManual: true`), generate the claim/clarifying draft, and send an immediate push alert with **1-tap deep-link** + copyable draft. The user can progress manual leads through **`Contacted` (`Coordinating`) → `PickupScheduled` → `Collected` / `FellThrough`** (or **`Dismiss`** at any pre-scheduled stage) via quick UI buttons.
2. **Per-Item Configurable Autonomy (for Messaging-Enabled Connectors):**
   - **`Semi-Auto` (Default — Phase 2):**
     - On qualifying `MATCH_HIGH` (`confidence >= 0.75`): AI automatically sends a concise, polite initial claim stating general `Europe/London` availability.
     - On `MATCH_UNCERTAIN`: AI automatically sends a polite claim + targeted clarifying question.
     - For all subsequent giver replies: the **single reply-drafting LLM call** returns structured `{ action: 'reply' | 'escalate', escalationReason?, draft? }` (zero extra classifier calls). If `reply`, the draft is saved with a monotonic `draftVersion` and sent to the user for **1-tap Approve / Edit / Send**.
   - **`Draft-Only` (Phase 2):** Even the initial message requires 1-tap user approval before sending.
   - **`Full Autopilot` *(Phase 3)*:** AI conducts the full scheduling loop within `Europe/London` availability windows, confirms the pickup slot, optionally shares a user-supplied secondary phone number once the time is agreed, and alerts the user with confirmed pickup details—escalating on edge cases or guardrail triggers.
3. **Human Takeover:** User can jump into any active outreach thread (`OutreachSent`, `Clarifying`, or `Coordinating`) manually at any point, transitioning the lead to `HumanTakeover` (pausing AI auto-responses and suppressing `OutreachSent`/`Clarifying` no-reply auto-timeouts on that thread until resumed or resolved).

### FR-5: Safety, Privacy, Anti-Scam & Prompt-Injection Guardrails
Enforced **both** programmatically (deterministic post-generation policy validator before any message is dispatched) and via prompt instructions:

| Rule Category | Requirement |
|---|---|
| **Allowed Info (Default)** | First name, general area (London postcode district/borough only, e.g., `E8` / `SW9`), and `Europe/London` pickup availability windows. |
| **Conditional Info *(Phase 3)*** | Optional user-supplied secondary/burner phone number may be shared **only after** a pickup time is mutually agreed (never in initial outreach; subject to platform off-platform-contact rules). |
| **Strictly Prohibited (Deterministic Block)** | Outgoing policy validator rejects any message containing full UK postcodes/street addresses, full surname, personal email, phone numbers (pre-agreement), bank/sort-code/payment details, or verification codes. |
| **Prompt-Injection Defense** | Listing text and giver replies are wrapped as untrusted data; AI calls run with **zero tools, zero MCP servers, and zero plugins** (preventing local execution). *Honest limit:* deterministic regex cannot catch every semantic manipulation (e.g., spelled-out numbers or social engineering), so **Semi-Auto human approval on all follow-ups** is the primary defense against output steering (and Phase 3 Autopilot uses strict structured reply templates). |
| **Mandatory Escalation Triggers** | Immediately pause AI (`Escalated`) and alert the user if the giver: (1) asks for money, deposit, or "courier/shipping fee" (high incidence in London freebies), (2) sends an off-platform payment or suspicious external link, (3) asks an unexpected personal/technical question outside the user's profile (classified inside the same reply-drafting LLM call), or (4) behaves abusively/suspiciously. |
| **Physical Meetup Safety** | In Semi-Auto, follow-up drafts proposing or confirming a pickup slot (`Coordinating → PickupScheduled`) must explicitly include a pickup-location and daylight/public-handoff check for user review before approval. |

### FR-6: Lifecycle State Machines, Parallel Leads & Undo-Safe Auto-Cancellation

#### Wanted Item Lifecycle
```mermaid
stateDiagram-v2
    [*] --> DraftIntake: User enters plain-English item
    DraftIntake --> Searching: User approves AI specs
    Searching --> Searching: Parallel leads opened / scheduled / partial qty collected
    Searching --> Fulfilled: quantityCollected == quantityNeeded
    Fulfilled --> Searching: User taps Undo within grace window (qty decremented)
    Searching --> Paused: User pauses search
    Paused --> Searching: User resumes search
    Searching --> Archived: User archives / cancels item
    Paused --> Archived: User archives item
    Fulfilled --> Archived: Optional archive
    Archived --> [*]
```

#### Per-Listing Lead / Conversation Lifecycle
```mermaid
stateDiagram-v2
    [*] --> Detected: Stage 1 (+ Stage 2 from Phase 2) Match
    Detected --> ManualOutreachPending: supportsMessaging == false or messaging Degraded (isManual)
    Detected --> OutreachPending: Draft-Only mode
    Detected --> OutreachSent: Semi-Auto / Full Auto (P3)

    ManualOutreachPending --> Coordinating: User marks contacted (isManual)
    ManualOutreachPending --> Dismissed: User skips / 48h expiry / fulfilled before contact

    OutreachPending --> OutreachSent: User approves (draftVersion matches)
    OutreachPending --> Dismissed: User skips / 48h expiry / fulfilled

    OutreachSent --> Clarifying: Waiting on spec / area answer
    OutreachSent --> Coordinating: Giver responds positively
    OutreachSent --> HumanTakeover: User replies manually
    OutreachSent --> FellThrough: Listing taken / 72h no-reply timeout

    Clarifying --> Coordinating: Confirmed compatible
    Clarifying --> HumanTakeover: User replies manually
    Clarifying --> Dismissed: Incompatible / damaged
    Clarifying --> FellThrough: 72h no-reply timeout

    Coordinating --> HumanTakeover: User replies manually
    HumanTakeover --> Coordinating: User re-enables AI
    HumanTakeover --> PickupScheduled: User marks scheduled
    HumanTakeover --> Dismissed: User dismisses lead
    HumanTakeover --> FellThrough: User marks fell through / 96h inactivity timeout
    Coordinating --> Escalated: Guardrail / scam / unexpected question
    Escalated --> Coordinating: User resolves
    Escalated --> FellThrough: 72h unresolved expiry
    Coordinating --> PickupScheduled: Time & location agreed (or user marks scheduled)
    Coordinating --> Dismissed: User dismisses lead
    Coordinating --> FellThrough: 96h inactivity timeout

    PickupScheduled --> Collected: User taps Confirm Picked Up
    Collected --> PickupScheduled: User taps Undo within configured grace window
    PickupScheduled --> FellThrough: User taps Fell Through / giver ghosts / item taken / 24h unanswered post-window prompt
    FellThrough --> PickupScheduled: User reopens timeout-closed lead

    OutreachSent --> CancelPending: Another lead confirmed (saves priorState)
    Clarifying --> CancelPending: Another lead confirmed (saves priorState)
    Coordinating --> CancelPending: Another lead confirmed, automated (saves priorState)
    PickupScheduled --> CancelPending: Another lead confirmed, automated (saves priorState)
    CancelPending --> OutreachSent: Undo (if priorState == OutreachSent)
    CancelPending --> Clarifying: Undo (if priorState == Clarifying)
    CancelPending --> Coordinating: Undo (if priorState == Coordinating)
    CancelPending --> PickupScheduled: Undo (if priorState == PickupScheduled)
    CancelPending --> AutoCancelled: Grace window expires -> polite cancel sent

    HumanTakeover --> ManualCancelRequired: Another lead confirmed (saves priorState)
    Escalated --> ManualCancelRequired: Another lead confirmed (saves priorState)
    Coordinating --> ManualCancelRequired: Another lead confirmed, isManual (saves priorState)
    PickupScheduled --> ManualCancelRequired: Another lead confirmed, isManual (saves priorState)
    ManualCancelRequired --> HumanTakeover: Undo (if priorState == HumanTakeover)
    ManualCancelRequired --> Escalated: Undo (if priorState == Escalated)
    ManualCancelRequired --> Coordinating: Undo (if priorState == Coordinating)
    ManualCancelRequired --> PickupScheduled: Undo (if priorState == PickupScheduled)
    ManualCancelRequired --> Dismissed: User marks manually cancelled
```

#### Parallel Search, Undo Grace Window & Zombie-State Rules
1. **Continuous Parallel Pursuit:** While a `WantedItem` is `Searching`, discovery and outreach continue in parallel across all matching leads—even if another lead is already in `Coordinating` or `PickupScheduled`—until the user explicitly confirms pickup.
2. **Confirm Picked Up + State-Preserving Undo Grace Window:**
   - User taps **"Confirm Picked Up"** on a lead (Web UI or `ntfy` action).
   - System increments `quantityCollected`. If `quantityCollected < quantityNeeded`, the item stays `Searching`.
   - Once `quantityCollected == quantityNeeded`:
     1. Item pauses new searches (`Fulfilled`), with Undo permitted during the grace window.
     2. Every other **automated** active thread (`OutreachSent`, `Clarifying`, `Coordinating`, `PickupScheduled`) records its exact `priorState`, transitions to `CancelPending`, and enqueues a **delayed cancellation job (default 3-minute grace window, configurable; plus an immediate "Send Now" button in the UI)**.
     3. Every other **user-owned** active thread (`HumanTakeover`, `Escalated`, or contacted `isManual` leads) records `priorState` and transitions to **`ManualCancelRequired`**, surfacing a checklist/notification reminding the user to politely cancel those personal threads. Uncontacted `ManualOutreachPending` / `OutreachPending` leads simply close as `Dismissed`.
     4. If the user taps **Undo** before the grace window expires: queued cancellation jobs are cancelled, `quantityCollected` is decremented, `Fulfilled → Searching`, `Collected → PickupScheduled`, and every `CancelPending` / `ManualCancelRequired` lead is restored to its exact `priorState`.
     5. Once the grace window expires, Magpie **auto-sends a polite cancellation message** to every `CancelPending` thread and marks it `AutoCancelled`.
3. **Anti-Zombie Timeouts & Pickup Reminders:**
   - `OutreachPending` / `ManualOutreachPending`: auto-expire to `Dismissed` after **48h** untouched.
   - `OutreachSent` / `Clarifying` / `Escalated`: auto-close to `FellThrough` after **72h** with no response/resolution.
   - `Coordinating` / `HumanTakeover`: stale warning at 48h, auto-close `FellThrough` at **96h** inactivity (manual takeover explicitly suppresses the 72h `OutreachSent`/`Clarifying` no-reply timeout).
   - `PickupScheduled`: sends a **"Did you pick this up?"** prompt **2 hours after** the agreed pickup window ends; if unanswered for **24 hours** after the prompt, auto-closes to `FellThrough` (preventing forgotten confirmations from keeping parallel outreach running forever; user can still reopen a timeout-closed lead in the UI and confirm pickup). Re-entering `PickupScheduled` via Undo (from `Collected`, `CancelPending`, or `ManualCancelRequired`) or via Reopen (`FellThrough → PickupScheduled`) re-arms the 2h reminder and 24h auto-close timer from the current time so an already-elapsed pickup window never causes immediate re-closure.

### FR-7: User Interface & Notifications
1. **Mobile-Friendly Web UI (PWA):**
   - **Wanted List Dashboard:** Active items, fulfilled/archived history, `quantityCollected / quantityNeeded`, Pause/Resume, and per-item overrides.
   - **AI Intake Screen:** Plain-English input → live editable preview of keywords, **unverified donor-model suggestions** (explicit approve/remove checkboxes), haulage/transport caps, and exclusions.
   - **Matches & Conversations Inbox:** Unified cross-platform inbox showing thumbnails, Stage-1 match info (plus AI verdict, numeric **confidence**, and reasoning once Stage 2 activates in Phase 2), dedup badge with **Unmerge** control, **Copy Draft & Open Listing** card + manual status buttons (`Mark Contacted` / `Mark Scheduled` / `Dismiss`) for read-only connectors, `ManualCancelRequired` checklist, and **1-tap Approve / Edit / Dismiss** controls for pending drafts.
   - **Scheduled Pickups View:** Upcoming pickups (`Europe/London` times), area/contact notes, **"Confirm Picked Up"** (with live **Undo** banner & **Send Now** button during grace window), and **"Fell Through"** buttons.
   - **System Health, Quota & Maintenance Panel:** Per-connector health/auth state (with re-auth instructions), daily AI quota usage vs. caps, dry-run toggle, and a **Purge Old Data** button (strictly terminal records only).
2. **Pluggable Notification Alerts (`ntfy` default):**
   - Alerts for: Manual outreach ready (deep-link + draft), Draft reply awaiting approval, Escalation/Guardrail trigger, Manual cancellation reminder (`ManualCancelRequired`), Post-window *"Did you pick this up?"* reminder, Connector auth expiry/checkpoint, and Quota exhaustion.

---

## 4. Non-Functional Requirements & Strict £0/Month Engineering

### 4.1 Zero-Cost Operating Guardrails & Hardware Realism
> [!IMPORTANT]
> Because **£0/month** is a hard requirement, the system enforces software-level quota governors and circuit breakers so a bug or London scan burst can never trigger cloud or API overage charges.

- **Zero-Billing Hosting Topology (Local-Primary + Cloudflare Edge):**
  - **Local Always-On Host (Sole Authoritative Primary):** Runs the Core Engine, local SQLite (WAL), Platform Connectors, and AI Adapter(s) on your home machine—giving a London/UK residential IP and £0 compute/egress.
  - **Minimum Realistic Hardware:**
    - *Core + HTTP/API/IMAP Connectors + Cloud/OpenCode AI:* Any low-power always-on Linux box or Raspberry Pi (≥1–2 GB RAM).
    - *Phase 3 Headless Browser Connectors or Local Ollama Vision:* Requires an x86 mini-PC / old laptop / desktop (≥4–8 GB RAM; not a low-RAM Raspberry Pi).
  - **Cloudflare Free Tier (Edge & UI):** Hosts the PWA Web UI on **Cloudflare Pages** and provides free encrypted remote access via **Cloudflare Tunnel (`cloudflared`)** + **Cloudflare Access**—no open router ports, no paid TLS, no paid VPS.
  - **No Active Cloud DB Sync:** Local SQLite is the single authoritative database (avoiding split-brain complexity; GCP `e2-micro` is not part of the active v1 topology).
- **Image Cache vs. Permanent Audit Trail:**
  - **Permanent Audit Trail (SQLite):** Keeps every listing's metadata, text, AI verdict, numeric `confidence`, reasoning, messages drafted/sent, and auto-cancellations until manually purged by the user.
  - **Ephemeral Image Cache (7–14 day TTL):** Fetch thumbnails (not multi-MB originals) for Stage-2 checks and expire cached raw images after 7–14 days (optionally retaining one small compressed WebP thumbnail for active/confirmed leads until purged).

### 4.2 Security, Privacy & Reliability
- **Remote Access & Action Auth:**
  - **Cloudflare Access (Zero Trust Free Tier):** Protects the Web UI and Core API over Cloudflare Tunnel via email OTP / GitHub login.
  - **Cloudflare Access Bypass for Quick Actions:** Route **`POST /api/actions`** has an explicit Cloudflare Access **Bypass** policy. Action tokens are passed via **`Authorization: Bearer <token>` header or JSON POST body** (never in the URL path/query string where proxies log them), verified via HMAC signature + `IStorageProvider.actionTokens.consumeAtomic`, and bound to:
    - Concrete TTLs (**15 min** draft approval/skip; **2h** pickup confirm/fell-through; **Undo TTL derived dynamically from the configured grace window**, default 3 min, so `ntfy` Undo never expires before UI Undo).
    - **Scoped payload binding for every action type:** all tokens sign `(action, leadId, actionId)`; `Approve & Send` additionally binds `(draftId, draftVersion)` (returning `409 Conflict` if superseded), and `Undo` additionally binds `(fulfilmentEventId)` so stale taps cannot mutate unrelated state.
  - **Optional Self-Hosted `ntfy` Hostname:** If self-hosting `ntfy`, expose it on a dedicated tunnel hostname (`ntfy.<domain>`) authenticated by `ntfy`'s own token auth (outside Cloudflare Access so mobile subscriptions work).
- **Credential Store & Honest Threat Model:** Platform session cookies, mailbox IMAP/SMTP App Passwords, API keys, and tokens are stored encrypted at rest outside SQLite (key via OS keyring or local `.env`), never logged in plaintext. *Threat model:* protects against accidental exposure via SQLite backups, git commits, or debug logs; does **not** defend against a compromised root user on the host machine.
- **Data Hygiene (Safe Purge):** User-triggered **Purge Old Data** deletes only **terminal** records (`Archived` items and `Collected` / `FellThrough` / `Dismissed` / `AutoCancelled` leads older than a configurable retention window—default **30 days**, set in `config/plugins.config.yaml`)—strictly refusing to touch active items or open conversations.
- **Dry-Run / Shadow Mode:** Global and per-connector `dryRun` toggle that runs discovery, Stage-1/2 matching, and drafts messages to logs/UI *without* sending real messages.
- **Resilience & Backups:** Exponential backoff on transient errors, idempotent message sends (`idempotencyKey`), automated daily local SQLite backup (`sqlite3 .backup` — protects against DB corruption or accidental deletion, *not* host disk failure unless synced off-host by the user), and clean graceful shutdown resuming pending jobs on restart.

---

## 5. Technical Stack & Workspace Monorepo Structure

All module contracts are implemented in a **unified TypeScript (Node.js) workspace monorepo**, toggled and ordered via a single canonical configuration file: **`config/plugins.config.yaml`**.

### 5.1 Locked Architecture vs. Phase 0 Tooling Choices

| Layer | Status | Choice |
|---|---|---|
| **Language & Runtime** | Locked | **Unified TypeScript (Node.js)** with `worker_threads` for CPU-heavy parsing/hashing |
| **Monorepo Layout** | Locked | **Workspace Monorepo** (`packages/*`, `apps/*`, `plugins/*`) + `config/plugins.config.yaml` |
| **Database & Queue** | Locked | **Local SQLite (WAL mode)** as sole authoritative store + SQLite job & `actionTokens` tables |
| **Edge, UI & Auth** | Locked | **Cloudflare Pages** (PWA) + **Cloudflare Tunnel** + **Cloudflare Access** (with `POST /api/actions` Bypass + Bearer HMAC tokens) |
| **AI Router (Day 1)** | Locked (spike-gated default) | Pluggable `IAIProvider` (capability-aware vision/text failover): **OpenCode** (isolated zero-tool/zero-MCP dual-mode, pending Phase 0 spike) + **Direct Free-Tier HTTP** adapter + **Ollama** (Phase 3) |
| **Notifications (Day 1)** | Locked | **`ntfy`** (Phase 1 default: redacted public `ntfy.sh`; optional self-hosted on separate hostname) + swappable Telegram/Discord/Web Push (Phase 3) |
| **Package Manager / SQLite Driver / Web Framework** | Open (finalize at Phase 0 start) | `pnpm` vs `npm` workspaces · `better-sqlite3` vs `node:sqlite` · React+Vite vs SvelteKit |

### 5.2 Workspace Package Layout

```text
magpie/
├── config/
│   └── plugins.config.yaml          # Single canonical toggle & routing config for all modules
├── docs/
│   ├── requirements_spec.md         # This specification
│   └── discovery_context.md         # Design decision log & cross-review convergence
├── packages/
│   ├── contracts/                   # Pure TS interfaces, Zod schemas, error taxonomy
│   └── core/                        # Orchestrator, SQLite WAL, worker_threads, guardrails, API
├── apps/
│   └── web/                         # Mobile-friendly PWA dashboard (Cloudflare Pages)
└── plugins/
    ├── ai/
    │   ├── opencode/                # Dual-mode isolated zero-tool/zero-MCP OpenCode adapter (spike-gated)
    │   ├── free-http/               # Lightweight direct free-tier HTTP adapter (Gemini vision/text; Groq/OpenRouter)
    │   └── ollama/                  # Phase 3 local fallback adapter
    ├── notifications/
    │   └── ntfy/                    # Phase 1 default push + deep-links / Bearer HMAC action callbacks
    ├── availability/
    │   └── weekly-rules/            # Phase 1 Europe/London wall-clock + London centroid table + postcodes.io
    └── connectors/
        ├── mock/                    # Phase 0 offline test & dry-run connector
        ├── trash-nothing/           # Phase 1 pilot: London Freecycle/Freegle discovery + deep-link (read-only API)
        ├── gumtree/                 # Phase 1 pilot: London Freebies discovery (+ messaging after session spike)
        ├── craigslist/              # Phase 1 supplement: London Free discovery + IMAP/SMTP email-relay messaging
        ├── olio/                    # Phase 3 plugin (high London density; mobile API/session)
        ├── facebook-marketplace/    # Phase 3 plugin (browser/session child process)
        └── nextdoor/                # Phase 3 plugin (browser/session child process)
```

---

## 6. Phased Delivery Roadmap, Go/No-Go Spikes & Exit Criteria

### Phase 0 — Go/No-Go Spikes, Monorepo Skeleton, Contracts & Offline Harness
- **Pre-build Go/No-Go Spikes (with explicit fallback branches):**
  1. **OpenCode Isolation & Reliability Spike:** Verify isolated empty cwd + explicit zero-tool / zero-MCP / zero-plugin / zero-skill config (confirming Repowise MCP and global plugins are *not* loaded), verify session cleanup of untrusted text, verify `opencode serve` vs `opencode run` parity, measure fixed system-prompt token overhead, test ≥95% valid JSON over ~20 hostile listing prompts, and verify `--file` image verdict support. **No-Go fallback:** promote `plugins/ai/free-http` (Gemini Free Tier) to Phase 1 default and restrict OpenCode to low-frequency intake/outreach (or disabled).
  2. **Trash Nothing Spike:** Verify API key approval and live London group/post search. **No-Go/delay fallback:** start Phase 1 on Gumtree London + Craigslist London and enable Trash Nothing once the key is issued.
  3. **Gumtree London Spike:** Verify reliable unauthenticated freebies discovery without immediate bot-blocking. **No-Go fallback:** defer Gumtree to the Phase 3 browser-session spike and launch Phase 1 on Trash Nothing + Craigslist London.
  4. **Craigslist London & Email-Relay Spike:** Verify live London freebie feed volume + dedicated £0 mailbox IMAP/SMTP relay reply threading. **No-Go fallback:** keep Craigslist optional and run Phase 1 discovery + deep-links on Trash Nothing + Gumtree.
- **Build:**
  - Scaffold TypeScript workspace monorepo (`packages/contracts`, `packages/core`, `apps/web`, `plugins/*`, `config/plugins.config.yaml`).
  - Implement canonical Zod/TS schemas (`WantedItem`, `Listing`, `Lead`, `Message`, `UserProfile`, `PluginManifest`), connector error taxonomy, idempotent `sendMessage`, `actionTokens`, and `IStorageProvider` operations.
  - Implement SQLite WAL store, daily local backup script, Quota Governor, Dry-Run mode, Bearer HMAC action token verifier (with draft-version binding), `worker_threads` pool, and `plugins/connectors/mock` + mock AI provider.
- **Exit Criteria:** Automated contract test suite + offline end-to-end simulation passes (intake → Stage 1/2 with confidence thresholds → Semi-Auto & capability-gated fallback → Confirm Picked Up with configured-grace (default 3-min) state-preserving Undo → auto-cancel & `ManualCancelRequired`).

### Phase 1 — London Discovery Pilots, Stage-1 Filter, Intake, Mobile Web UI & `ntfy`
- Implement Phase 1 AI adapter(s) behind `IAIProvider` (`opencode` and/or `free-http` per spike outcome) and AI-Assisted Intake (with unverified donor-model review UI).
- Implement **Stage-1 deterministic filter** (price == £0, keyword inclusion/exclusion, London centroid/travel heuristic, unknown-location budget guard) so Phase 1 produces real matched leads immediately.
- Ship Mobile-Friendly Web UI (`apps/web` on Cloudflare Pages) + Cloudflare Tunnel + Cloudflare Access setup (including `POST /api/actions` Bypass policy).
- Implement `plugins/notifications/ntfy` (redacted public `ntfy.sh` default + optional separate-hostname self-hosted mode, dedup, quiet hours) and `plugins/availability/weekly-rules` (`Europe/London` wall-clock + London centroid table + `postcodes.io` + round-trip buffer).
- Implement **Phase 1 London Pilot Connectors** (per spike outcomes):
  - **`plugins/connectors/trash-nothing`** — London Freecycle/Freegle discovery + deep-link/draft fallback (`supportsMessaging: false`).
  - **`plugins/connectors/gumtree`** — London Freebies discovery + deep-link fallback (messaging deferred to session spike).
  - **`plugins/connectors/craigslist`** — London Free supplement with discovery + **dedicated-mailbox IMAP/SMTP email-relay messaging** (`messagingTransport: 'email-relay'`).
- **Exit Criteria:** 48-hour live London run across active Phase 1 pilots with zero unhandled crashes, zero quota overruns, verified `ntfy` alerts & Bearer HMAC quick actions over Cloudflare Tunnel, and **at least one real-platform matched lead progressed end-to-end** (alert → deep-link or Craigslist email-relay → Web UI tracking).

### Phase 2 — Multimodal Stage-2 Matching, Outreach Engine, Guardrails & Undo-Safe Auto-Cancellation
- Implement London-tuned cross-platform deduplication (`worker_threads` perceptual hashing + UI Unmerge).
- Implement Stage-2 multimodal AI matcher (capability-gated vision failover, structured verdict + numeric `confidence` thresholds + clarifying questions).
- Implement Outreach Engine (`Draft-Only` + `Semi-Auto` + capability-gated fallback), single-call reply/escalation classifier, programmatic privacy/anti-scam & prompt-injection guardrails, `HumanTakeover`, parallel lead tracking, anti-zombie timeouts + 2h post-pickup reminder (24h auto-close), and **Confirm Picked Up with configured-grace (default 3-min) state-preserving Undo** + polite auto-cancellation / `ManualCancelRequired`.
- **Exit Criteria:** End-to-end claim/clarify/undo/cancel verified on `mock` and `craigslist` (IMAP/SMTP email-relay) plus manual progression on `trash-nothing`/`gumtree`; guardrail test suite blocks simulated PII leaks, courier-fee scams, stale draft-version tokens, and prompt-injection payloads.

### Phase 3 — High-Density London Platforms & Advanced Automation
- Plug in remaining London/UK connectors (**Olio**, **Facebook Marketplace**, **Nextdoor**, plus optional Gumtree authenticated messaging), isolating headless-browser connectors in child processes with cookie/2FA/checkpoint re-auth alerts.
- Add **Local Ollama** adapter (for capable host hardware) and optional secondary notification plugins (Telegram, Discord, Web Push).
- Enable per-item **`Full Autopilot`** mode and optional **post-agreement secondary/burner phone sharing**.
- Add optional pluggable **Calendar Sync** (Google Calendar / CalDAV) and **TfL Unified API** live transit-time provider behind `IAvailabilityProvider`.

# Discovery & Architectural Context — Magpie

> [!NOTE]
> This document captures the full discovery context, explicit user directives, `/grill-me` design decision log (including rejected alternatives), multi-pass cross-agent review convergence, and workspace handoff state for **Magpie**.
>
> - **Initial Discovery & `/grill-me`:** Conversation [00884ad6-faef-42ef-97e1-8d9472d199f4](conversation://00884ad6-faef-42ef-97e1-8d9472d199f4) (2026-12-22 to 2026-12-24)
> - **Independent Critical Review & Convergence:** OpenCode session `ses_d5a33149fffeWPbtWm2VNP8gHy` (`muse-ember-1.1-free` → `ZERO_ISSUES_FOUND`) + independent `Nemotron 3.5 Super VL 120B A12B` audit (2026-12-24)
> - **Companion Specification:** [requirements_spec.md](requirements_spec.md)
> - **Interactive Visual Guide:** [magpie_quest_map.html](magpie_quest_map.html) (open in a browser for a skim-friendly tour of these decisions, the hunt loop, and rollout phases)

---

## 1. Origin, Motivation & Naming

- **Core Need:** A personal, always-on **London, UK** assistant for a user operating under a strict **£0/month** budget ("absolutely broke"). The user wants to enter desired items (typically small everyday or technical items such as replacement laptop LCD screens or pillows), have the system continuously monitor giveaway platforms, use AI to claim and negotiate free pickup, and keep searching until the user explicitly confirms pickup—at which point the item is retired from future searches.
- **Location Context:** User is **based in London**, which significantly impacts platform yield (strong London Trash Nothing/Freegle groups, viable Craigslist London free section, high Olio density), travel feasibility (Tube/Overground/bus/cycling + haulage matters far more than crow-flies miles), listing density (higher Stage-1 volume and dedup collision risk), and scam frequency (courier-fee/deposit scams).
- **Project Naming:** Originally drafted under the working title *Freebie Hunter*. During a naming workshop (top candidates: *Magpie*, *Spare*, *Glean*, *Dibs*), the user selected **Magpie** and moved the project into `/home/user/development/magpie`.

---

## 2. Explicit User Directives (Non-Negotiable Constraints)

These constraints were stated directly by the user and supersede generic architectural defaults:

1. **100% Pluggable, Rip-Out-and-Swap Architecture:**
   > *"The most important thing is that you build EVERYTHING as pluggable and maintainable in modules that can easily be ripped out and plugged in."*
   Every platform connector, AI provider, notification channel, availability source, and storage backend must sit behind strict contracts in `packages/contracts` and be toggled/reordered via `config/plugins.config.yaml`, with zero vendor/platform logic leaking into `packages/core`.
2. **Platform Connector Integration Posture (Mobile APIs Allowed):**
   When warned about Terms of Service and account-ban risks of reverse-engineered mobile APIs, the user cancelled the tiered-compliance question and explicitly directed:
   > *"Don't worry about the account bans. I can secure permission seperately - even if it is through the mobile APIs."*
   Connectors are therefore built as cleanly isolated plugins behind `IPlatformConnector` without forcing compliance restrictions into the core architecture—while still accounting honestly for engineering realities (auth sessions, 2FA/checkpoints, blast radius of personal accounts, and capability-gated fallback when a connector is read-only).
3. **Pluggable AI from Day One, Starting with OpenCode:**
   > *"Please make the AI that we use pluggable from the get go. At first, we can use opencode."*
   Core logic only calls `IAIProvider`, starting with a spike-validated isolated OpenCode plugin alongside a swappable direct free-tier HTTP adapter slot and Phase 3 local Ollama.
4. **Hard £0/Month Ceiling:**
   Local always-on host + Cloudflare Free Tier, backed by software-level quota governors and circuit breakers so no bug or London scan burst can ever incur charges.

---

## 3. Complete Design Decision Log (`/grill-me`)

Every branch of the design tree was resolved one-by-one. Rejected alternatives are recorded below so future work does not re-litigate settled choices.

### Round 1 — Product & Functional Scope

| # | Decision Area | Chosen Design | Rejected Alternatives |
|---|---|---|---|
| 1 | **Target Audience** | Personal single-user tool (minimal setup, no multi-tenant auth or billing) | Open-source self-hosted-first; multi-user hosted SaaS |
| 2 | **Listing Scope** | Strictly **£0 / free** listings + **"free for parts / broken"** donor electronics (e.g., dead laptop with intact compatible LCD) | Basic freebies only; haggling paid/stale listings down to free |
| 3 | **Platforms & Geography** | **London, UK**; all 6 platforms in scope: Freecycle/Freegle (Trash Nothing), Gumtree (Freebies), Craigslist (London Free), Olio, Facebook Marketplace (Free), Nextdoor (Free Finds) | Subset of platforms |
| 4 | **Integration Posture** | Fully pluggable per-platform connectors (official, IMAP/SMTP email-relay, or mobile/browser session); user handles platform permissions separately; capability-gated deep-link fallback for read-only connectors | Restricting core exclusively to email alerts |
| 5 | **AI Outreach Autonomy** | Configurable per item, defaulting to **`Semi-Auto`** (auto-send initial claim for speed; 1-tap approval on follow-up drafts); also supports `Draft-Only` and Phase 3 `Full Autopilot` | `Full Autopilot` default; `Draft-Only` default |
| 6 | **Availability & Travel** | `Europe/London` wall-clock door-to-door windows (`- 2×travel - 15m buffer`) + bundled London centroid table + `postcodes.io` (London-filtered) + London transport (`Walk`/`Cycle`/`Bus/Tube/Overground`/`Car`) + haulage limits first, behind pluggable `IAvailabilityProvider` for future Calendar & TfL API sync | Live Google Calendar/CalDAV sync from day 1; no scheduling data; unfiltered `/places` lookup |
| 7 | **Matching Engine** | Two-stage pipeline (Stage 1 deterministic filter with unknown-location cap: max 20/day in P1, 20% of Stage-2 quota from P2 → Stage 2 multimodal AI with numeric `confidence` thresholds & capability-gated vision failover) + **targeted clarifying questions** | Strict match only; text-only matching; silent vision-to-text failover |
| 8 | **Parallel Leads & Cancellation** | **Keep full auto-outreach running in parallel** on multiple leads until pickup is confirmed, then enqueue polite cancellations behind a **configurable (default 3-min) state-preserving Undo grace window** (`priorState` restored on Undo; `ManualCancelRequired` checklist for user-owned threads) | Pause outreach once one pickup is scheduled; irreversible zero-delay cancel; losing `priorState` on Undo |
| 9 | **User Interface** | Mobile-friendly Web UI (PWA) + pluggable notification channel | Chat-bot only (Telegram/Discord); Web UI only; native mobile app |
| 10 | **Hosting & Budget Mix** | Always-on local host (sole authoritative DB) + Cloudflare Free Tier (strictly £0/month) + pluggable AI router | 100% local-only AI; low-cost paid cloud; active multi-host GCP DB sync |
| 11 | **Item Intake UX** | **AI-assisted intake** — plain-English input expanded into editable keywords, unverified donor-model suggestions (explicitly approved by user), condition/hygiene rules, haulage limits, and exclusions | Manual structured form only; raw unstructured text only |
| 12 | **Safety & Privacy Guardrails** | Programmatic validator + prompt constraints + zero-tool/zero-MCP AI isolation: default shares first name, London postcode district, `Europe/London` windows; single-call reply/escalation classifier; Phase 3 optional user-supplied secondary phone *after* pickup time is agreed; immediate escalation on courier-fee/deposit scams | Strict no-phone-ever; minimal prompt-only guardrails; extra LLM judge call |

### Round 2 — Technical Stack, Topology & Phase 1 Scope

| # | Decision Area | Chosen Design | Rejected Alternatives |
|---|---|---|---|
| 13 | **Language & Runtime** | **Unified TypeScript (Node.js)** + `worker_threads` for CPU-heavy parsing/perceptual hashing | Python backend + TS Web UI; polyglot HTTP/IPC microservices |
| 14 | **Hosting Split** | **Local-primary + Cloudflare edge:** Core Engine, SQLite (sole authoritative store), Connectors, AI adapters on local always-on hardware (London/UK residential IP); Web UI on Cloudflare Pages; remote access via Cloudflare Tunnel (`cloudflared`) | GCP `e2-micro` primary (1 GB RAM, US IP); multi-host DB sync |
| 15 | **OpenCode Adapter Mode** | **Dual-mode (`opencode serve` HTTP + `opencode run` CLI) with strict isolation** (empty cwd, zero-tool/zero-MCP/zero-plugin/zero-skill config, session purge), validated via Phase 0 spike alongside a direct free-tier HTTP adapter | Unsandboxed default agent; repo-cwd invocation inheriting `opencode.jsonc`/MCP |
| 16 | **Phase 1 Pilot Connectors** | **`mock`** + **`trash-nothing`** (London discovery + deep-link fallback — read-only API) + **`gumtree`** (London discovery; messaging gated on session spike) + **`craigslist`** (London supplement: discovery + dedicated-mailbox IMAP/SMTP email-relay) — each with explicit Phase 0 spike fallback branches | Assuming Trash Nothing / Gumtree support day-one API messaging; unspecified email infra |
| 17 | **Phase 1 Notification Plugin** | **`ntfy`** (Phase 1 default: redacted public `ntfy.sh` with high-entropy topic; optional self-hosted on a **separate tunnel hostname** outside Cloudflare Access using `ntfy` auth) + deep-links & Bearer HMAC quick-actions | Telegram/Discord/Web Push as P1 default; unredacted pickup details on public `ntfy.sh`; self-hosted `ntfy` behind Access OTP |
| 18 | **Monorepo Structure** | **Modular TypeScript workspace monorepo** (`packages/contracts`, `packages/core`, `apps/web`, `plugins/*`) configured via single canonical `config/plugins.config.yaml` | Single TS project with `src/plugins/*` folders; out-of-process microservices (child process used only for future browser connectors) |
| 19 | **Remote Access Security** | **Cloudflare Access (Zero Trust Free Tier)** over Cloudflare Tunnel + **explicit Bypass on `POST /api/actions`** authenticated via **Bearer/body HMAC tokens** (never URL path), concrete/grace-derived TTLs, `actionTokens.consumeAtomic`, and scoped payload binding `(action, leadId, actionId)` (+ `draftVersion` for Approve, `fulfilmentEventId` for Undo) | Custom app passphrase/JWT login; Tailscale-only VPN; bearer tokens in URL path; unversioned draft approval tokens |

---

## 4. Cross-Agent Critical Review & Convergence Log (2026-12-24)

OpenCode (`ses_d5a33149fffeWPbtWm2VNP8gHy`) independently audited the Antigravity spec across multiple strict passes, with live empirical checks and full convergence.

### Verified Empirical Findings
- **Trash Nothing v1.4 OpenAPI is strictly read-only:** All 12 endpoints (`/posts`, `/posts/search`, `/groups`, etc.) are `GET`-only — zero messaging/reply endpoints exist. Capability-gated fallback (`ManualOutreachPending`) is therefore a Day 1 requirement.
- **Local `opencode v2.6.6` realities:** Supports `--file`, `--format json`, `--archived`, `--agent`, and `opencode serve` with \$0 free models (`opencode/muse-ember-1.1-free`). **However:** (1) `--format json` is an event stream, not schema enforcement; (2) a one-line `opencode run --agent plan` call burned **3,371 input tokens** of fixed system-prompt overhead; and (3) launching inside the project root inherits `opencode.jsonc` (including the Repowise MCP server), global config, plugins, and skills—so "zero-tool" requires explicit cwd + zero-MCP/zero-plugin isolation and session cleanup.
- **`postcodes.io/places` ambiguity:** Tested `/places?q=Clapham` — returns non-London Claphams (`LA2`, `EX6`, `MK41`), proving London neighbourhood lookups must use a bundled Greater London centroid table + London-filtered queries.

### Converged Spec Fixes Applied
- **State machines & Undo:** Preserved exact `priorState` on `CancelPending` / `ManualCancelRequired`, added explicit Undo edges (`Fulfilled → Searching`, `Collected → PickupScheduled`), re-armed `PickupScheduled` 2h/24h timers from current time on Undo/Reopen, derived Undo token TTL dynamically from the configured grace window, allowed `HumanTakeover` entry from `OutreachSent`/`Clarifying`/`Coordinating` (with progression to `PickupScheduled`/`Dismissed`/`FellThrough`), added `Coordinating → Dismissed`, handled user-owned/manual threads via `ManualCancelRequired`, mapped `healthCheck` statuses to circuit-breaker states, and added anti-zombie timeouts (48–96h) + 2h post-pickup confirmation reminder (auto-closing to `FellThrough` after 24h unanswered, with reopen path).
- **Email-relay & `ntfy`/Access:** Specified dedicated £0 mailbox (IMAP + SMTP, spam polling, `Message-ID`/`In-Reply-To` threading, `SEND_AMBIGUOUS` SMTP caveat); separated optional self-hosted `ntfy` onto its own tunnel hostname; moved HMAC action tokens from URL path to `Authorization: Bearer` / POST body (`POST /api/actions`) with concrete/grace-derived TTLs, `IStorageProvider.actionTokens.consumeAtomic`, and scoped payload binding `(action, leadId, actionId)` (+ `draftVersion` / `fulfilmentEventId`).
- **Matching, Location & Availability:** Defined deterministic `confidence` routing thresholds (`>= 0.75` auto-claim, `0.45–0.75` demoted to uncertain, `< 0.45` discard), capability-gated vision failover (never silently degrading to text-only Groq), unknown-location cap (max 20/day per item in Phase 1; 20% of daily Stage-2 quota from Phase 2), Phase 1 London travel heuristic with configurable `+25%` borderline-pass margin (`travelBorderline: true`), configurable quiet-hours bypass for time-critical claim alerts (`ManualOutreachPending` / `MATCH_HIGH` drafts), meetup-safety check bound to `Coordinating → PickupScheduled` approval, and door-to-door availability window subtraction (`2 × travel + 15m buffer`).
- **Sequencing & Housekeeping:** Added per-spike Go/No-Go fallback branches to Phase 0, pulled Stage-1 filtering + 1 real-platform E2E lead into Phase 1 exit criteria, enforced single-call reply/escalation classification, clarified backup scope (corruption/deletion, not disk death), guarded Purge Old Data to terminal records older than a configurable retention window (default 30 days in `config/plugins.config.yaml`), canonicalized `config/plugins.config.yaml`, and removed GCP from active DB topology.
- **Explicitly kept out (personal-tool scope):** Formal GDPR compliance pipelines and full out-of-process microservices.

---

## 5. Workspace State & Immediate Next Steps

Repository root: `/home/user/development/magpie` (`git init` on `main`, no commits yet).

- **Documentation:** [README.md](../README.md), [docs/requirements_spec.md](requirements_spec.md), [docs/discovery_context.md](discovery_context.md).
- **Code Index:** `repowise 0.65.0` installed via `uv tool`, keyless index initialized in `.repowise/` (gitignored), wired to OpenCode ([opencode.jsonc](../opencode.jsonc), [AGENTS.md](../AGENTS.md)) and git hooks.

### Next Milestone: Phase 0 Prep
1. **Run the Phase 0 OpenCode Isolation & Reliability Spike** (empty cwd + zero-tool/zero-MCP/zero-plugin isolation, `serve` vs `run` parity, overhead check, ~20 hostile-prompt JSON parse rate, `--file` image verdict, session cleanup).
2. **Confirm Phase 0 Tooling Choices** (`pnpm` vs `npm` workspaces, `better-sqlite3` vs `node:sqlite`, React+Vite vs SvelteKit).
3. **Commit Docs Baseline & Scaffold Phase 0** (`packages/contracts`, `packages/core`, `config/plugins.config.yaml`, `plugins/connectors/mock`, mock AI provider).

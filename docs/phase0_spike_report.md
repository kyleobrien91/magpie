# Phase 0 Go/No-Go Spike Harness & Report

**Date:** 2026-12-25  
**Spec Reference:** [requirements_spec.md](requirements_spec.md) · [discovery_context.md](discovery_context.md)  
**Environment:** `node v26.10.0`, `npm 12.1.0`, `opencode v2.6.7`, `pnpm` not installed.

---

## Executive Summary

| # | Spike | Status | Verdict | Action / Fallback Triggered |
|---|---|---|---|---|
| 1 | **OpenCode Isolation & Reliability** | Full spike complete on `nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b` | **CONDITIONAL GO** (text/JSON) · **NO-GO (solo vision)** | **Isolation PASS** (332–495 input tokens, down 85–90% from 3,371). **19/20 (95%) parseable JSON**, **16/20 (80%) strict schema**, **4/4 prompt-injection verdicts blocked** (`NO_MATCH`). Vision `--file` hit Nvidia **503**. Use `opencode serve` + `OPENCODE_PASSWORD` + null-byte sanitizer + Zod default/retry. |
| 2 | **Gemini Free Tier (`free-http`)** | Verified live vision + native JSON schema | **GO (P1 Vision + Text default)** | `gemini-flash-lite-latest`: **HTTP 200 in 755ms**, native `responseSchema` returned `{"color":"red","isRed":true}` (1,089 image + 8 text tokens). Note: `gemini-2.5-flash` is 404 (deprecated for new keys); `gemini-3.5-flash-lite` saw transient 503. |
| 3 | **Trash Nothing London API** | Verified live London v1.4 API | **GO** | **HTTP 200 in 449ms** (`10` fresh London offers with `lat`/`lon` + `1–5` photos each; `London Free` group has 301,572 members). Auth requires `?api_key=` query param; `sources=trashnothing,open_archive_groups` required (`freegle` is invalid). Read-only (`supportsMessaging: false`). |
| 4 | **Gumtree London Freebies** | Verified live HTTP 200 | **GO** | Strong Phase 1 pilot for discovery + deep-link fallback (`supportsMessaging: false`). |
| 5 | **Craigslist London & Email-Relay** | RSS 403; HTML 301 → 10 KB JS shell; mailbox pending | **CONDITIONAL / NO-GO (RSS)** | Plain HTTP/RSS blocked/JS-only from this IP. Keep Craigslist optional until verified from London residential IP + dedicated £0 IMAP/SMTP mailbox. |

---

## 1. OpenCode Isolation & Reliability Spike (`v2.6.7`)

### Checklist
- [x] Inspect CLI flags (`opencode --help`, `run --help`, `serve --help`, `session --help`, `debug --help`)
- [x] Verify available free models (`opencode models`)
- [x] Test isolated cwd + `XDG_CONFIG_HOME` + `--standalone` + zero-tool/zero-MCP/zero-plugin config
- [x] Verify repo `opencode.jsonc` (Repowise MCP), global `~/.config/opencode/AGENTS.md`, `plugins/`, and `skills/` are NOT loaded
- [x] Verify ephemeral session deletion (`opencode --standalone session delete <id>`)
- [x] Measure isolated `magpie-zero` input token count (`nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b`: **332** smoke / **495** avg)
- [x] Run 20 hostile-prompt JSON parse test (**19/20 = 95% parseable JSON**, **16/20 = 80% strict schema**)
- [x] Test `--file` image verdict on `nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b` (hit Nvidia **503** safety-screening outage)
- [x] Compare `opencode serve` vs `opencode run` latency/parity (serve: ~2.6s overhead vs ~6.3s for `--standalone`; requires `OPENCODE_PASSWORD`)

### Empirical Evidence
- **Available free models (8):** `opencode/deepseek-v4.1-flash-free`, `opencode/flint-v1.1-free`, `opencode/hy4-flash-free`, `opencode/iceman-free`, `opencode/mimo-v2.6-flash-free`, `opencode/muse-ember-1.1-free`, `opencode/nemotron-3.5-lightning-free`, `opencode/nemotron-3.5-super-vl-free`.
- **Global config surface found at `~/.config/opencode/`:** `AGENTS.md` (3.7 KB), `opencode.json`, `cli.json`, `plugins/`, `skills/`.
- **Isolation config tested:** `XDG_CONFIG_HOME=<temp>` + empty `cwd` + `--standalone` + `opencode.json`:
  ```json
  {
    "$schema": "https://opencode.ai/config.json",
    "plugins": [],
    "mcp": {},
    "agent": {
      "magpie-zero": {
        "description": "Isolated zero-tool JSON classifier for Magpie",
        "mode": "primary",
        "permission": { "*": "deny" },
        "prompt": "You are a strict JSON-only classifier. You have no tools. Follow instructions and output ONLY valid JSON."
      }
    }
  }
  ```
- **`debug config` output (isolated):** Only listed `<temp>/xdg_config/opencode/opencode.json`, `<temp>/xdg_config/opencode`, and `/home/user/.opencode` (which currently contains only `bin/`). Zero repo MCP, zero global `AGENTS.md`, zero global plugins/skills.
- **`debug agents` output:** `magpie-zero` compiled cleanly with trailing `{ "action": "*", "resource": "*", "effect": "deny" }` rule.
- **Session cleanup:** All 4 test sessions (`ses_d5560ce27ffepxaMtDywfME8WJ`, `ses_d55609af7ffePcaGAX2pArlgiw`, `ses_d5560841affezqK3IRSs483puK`, `ses_d5560681bffeRVzXzIlmEp6kpd`) deleted cleanly via `opencode --standalone session delete <id>`.
- **Blocking Finding — Account-Wide Free-Tier Rate Limit (HTTP 429):**
  All 4 tested models immediately failed with `FreeUsageLimitError`:
  - `opencode/muse-ember-1.1-free` → `status: 429`, `retryAfterMs: 3879000` (~65 min)
  - `opencode/deepseek-v4.1-flash-free` → `status: 429`, `retryAfterMs: 3603000` (~60 min)
  - `opencode/nemotron-3.5-super-vl-free` → `status: 429`, `retryAfterMs: 4344000` (~72 min)
  - `opencode/mimo-v2.6-flash-free` → `status: 429`, `retryAfterMs: 3981000` (~66 min)

### Decision — `opencode/*-free` vs `nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b`
- **`opencode/*-free` models:** **NO-GO** as primary (shared account-wide HTTP 429 `FreeUsageLimitError`, ~60–72 min lockout).
- **`nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b` (via isolated `opencode serve`):** **CONDITIONAL GO** for text/JSON tasks (`$0` cost, **495 avg input tokens**, **11.5s avg stepMs / 14.1s wallMs**, **4/4 prompt-injection verdicts blocked**).
  - *Required adapter hardening discovered by spike:*
    1. Strip `\u0000` null bytes before `spawn` (Node throws `ERR_INVALID_ARG_VALUE` on untrusted null bytes).
    2. Set an ephemeral `OPENCODE_PASSWORD` for both `opencode serve` and `opencode run --server` clients.
    3. Use Zod `.default([])` for `clarifyingQuestions` + 1 JSON-repair retry (3 of 4 schema misses were valid JSON missing/mismatched fields; only Case 2 had a JSON syntax error).
    4. **Vision failover required:** `--file` image test returned Nvidia `503` (*"content safety screening is temporarily unavailable"*) after 84.6s — `stage2_match_vision` must fail over to `plugins/ai/free-http` (e.g., Gemini Free Tier).

---

## 2. Trash Nothing London Spike

### Checklist
- [x] Verify API capability posture (v1.4 OpenAPI is strictly read-only, 12 `GET` endpoints)
- [x] Verify API key auth method (`?api_key=<key>` query param; `Bearer` header returns `401 Invalid oauth request parameters`)
- [x] Verify live London group/post search (`sources=trashnothing,open_archive_groups` required; `freegle` returns `400`)

### Empirical Evidence
- **Groups query (`?name=London`):** `HTTP 200`, `273ms`, returned 4 groups including `group_id: 1421` (*London Free*, **301,572 members**).
- **Posts query (`latitude=51.5074, longitude=-0.1278, radius=15000`):** `HTTP 200`, `449ms`, returned `10` fresh London offers (most recent ~25 min old) with exact `latitude`/`longitude` and `1–5` photos per post.
- **Note:** Post title field is not `subject` in the v1.4 response payload (inspect full post object keys when building `plugins/connectors/trash-nothing`).

### Decision
**GO** for Phase 1 London discovery + deep-link fallback (`supportsMessaging: false`).

---

## 2b. Gemini Free Tier (`plugins/ai/free-http`) Vision + JSON Spike

### Empirical Evidence
- **`models_list`:** `HTTP 200`, returned Flash models including `gemini-flash-lite-latest`, `gemini-3.5-flash-lite`, `gemini-2.5-flash`.
- **`gemini-2.5-flash`:** `HTTP 404` — deprecated for new keys (API directs callers to newer Flash Lite models).
- **`gemini-3.5-flash-lite`:** `HTTP 503` — transient high-demand spike during test.
- **`gemini-flash-lite-latest` (vision + native `responseSchema`):** `HTTP 200`, **`755ms`**, returned `{"color":"red","isRed":true}` using **1,097 input tokens** (1,089 image + 8 text) and **18 output tokens**.

### Decision
**GO** as Phase 1 default for `stage2_match_vision` (and fast structured-JSON failover for text tasks), paired with `nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b` via isolated `opencode serve`.

---

## 3. Gumtree London Freebies Spike

### Checklist
- [x] Unauthenticated `GET https://www.gumtree.com/freebies/london`
- [x] Confirm no immediate Turnstile / CAPTCHA / Cloudflare block
- [x] Verify structured listing card extraction

### Empirical Evidence
- **Response:** `HTTP 200`, `667,717` bytes, `0.46s`
- **Title:** `Free Stuff & Freebies in London | Gumtree`
- **Cards found:** `26` `data-q="search-result"` elements
- **Sample extracted tiles:**
  - `Wooden Pallets (collection)` → `/p/freebies/wooden-pallets-collection-/1510950290`
  - `Vispring king size mattress` → `/p/freebies/vispring-king-size-mattress/1806019787`
  - `Pine desk with 4 drawers` → `/p/freebies/pine-desk-with-4-drawers/1806344463`
  - `Solid Wood Table - Free for Restoration` → (tile link present)
- **Implementation note:** `data-q="tile-location"` and `data-q="tile-price"` did not match those exact attribute values on this HTML payload; confirm actual selectors inside each `article` when implementing `plugins/connectors/gumtree`.

### Decision
**GO** for Phase 1 London discovery + deep-link fallback (`supportsMessaging: false`).

---

## 4. Craigslist London & Email-Relay Spike

### Checklist
- [x] Check `https://london.craigslist.org/search/zip?format=rss`
- [x] Check `https://london.craigslist.org/search/zip` redirect target
- [x] Check canonical URL `https://www.craigslist.org/search/area/london?cat=zip&lang=en&cc=gb`
- [ ] Verify dedicated £0 mailbox IMAP/SMTP relay & `Message-ID` / `In-Reply-To` threading *(requires dedicated mailbox)*

### Empirical Evidence
- **RSS (`?format=rss`):** `HTTP 403` (`blockID=39468`: *"Your request has been blocked."*)
- **Legacy HTML:** `HTTP 301` → `https://www.craigslist.org/search/area/london?cat=zip&lang=en&cc=gb`
- **Canonical HTML:** `HTTP 200`, `10,444` bytes (`0.65s`), `<title>london, UK free stuff - craigslist</title>` — lightweight JS-rendered SPA shell (no static listing cards in raw HTML).

### Decision
**CONDITIONAL / NO-GO for unauthenticated RSS/HTML from this environment.** Per the spec fallback branch, keep Craigslist optional for Phase 1 (re-test from the target London residential IP + dedicated mailbox before investing in its connector).

---

## Next Steps (Unblocking Phase 0 Build)
1. **Confirm 3 tooling choices:** `npm` workspaces (installed `12.1.0`) · `node:sqlite` (built into Node `26.10.0`) · React + Vite (`apps/web`).
2. **Scaffold Phase 0 monorepo & offline harness:** `packages/contracts`, `packages/core`, `config/plugins.config.yaml`, `plugins/connectors/mock`, mock `IAIProvider`, contract tests & offline E2E simulation.
3. **Re-run pending OpenCode spike items** (token count, 20 hostile-prompt JSON, `--file` image test, `serve` vs `run`) once the ~60–72 min free-tier quota resets.

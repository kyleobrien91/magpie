# Magpie

Personal, £0/month London/UK free-item discovery and AI pickup coordinator built as a modular TypeScript workspace monorepo.

## Overview
- **Target Scope:** Strictly £0 / free listings across London & UK giveaway platforms, including broken/for-parts donor electronics (e.g., matching a free broken laptop to harvest a compatible LCD panel).
- **Modular by Design:** Every platform connector, AI provider, notification channel, availability source, and storage backend sits behind a strict interface contract in `packages/contracts` and is configured via `config/plugins.config.yaml`.
- **Capability-Gated Outreach:** Automatically claims/replies where a connector supports programmatic messaging, and falls back cleanly to instant push alerts + pre-drafted messages + 1-tap deep-links for read-only discovery platforms.
- **Zero-Cost Topology:** Local-primary (Core Engine, sole-source SQLite WAL, Connectors, pluggable AI adapters) + Cloudflare Free Tier edge (PWA Web UI on Cloudflare Pages, remote access via Cloudflare Tunnel + Cloudflare Access with `POST /api/actions` Bearer HMAC bypass, `ntfy` push alerts).

## Development & Testing
Always run tests via `npm test` (not `node --test` directly) so the `pretest` hook runs `tsc -b` and tests always execute against current compiled source:
```bash
npm run build && npm run typecheck && npm run lint && npm test
```

## Documentation
- [Magpie Quest Map (Interactive Visual Guide)](docs/magpie_quest_map.html) — Open in a browser for a gamified, ADHD-friendly overview of the docs, 6-step hunt loop, ADRs, and phases (with per-card skim timers and `localStorage` progress).
- [Requirements & Modular Architecture Specification](docs/requirements_spec.md)
- [Discovery & Architectural Context](docs/discovery_context.md)

## Planned Workspace Layout
```text
magpie/
├── config/
│   └── plugins.config.yaml  # Single canonical plugin & routing config
├── docs/                    # Architecture, requirements & decision logs
├── packages/
│   ├── contracts/           # Pure TS interfaces, Zod schemas & error taxonomy
│   └── core/                # Orchestrator, SQLite WAL, worker_threads, guardrails, API
├── apps/
│   └── web/                 # Mobile-friendly PWA dashboard (Cloudflare Pages)
└── plugins/
    ├── ai/                  # opencode (isolated zero-tool/zero-MCP dual-mode, spike-gated), free-http, ollama (P3)
    ├── notifications/       # ntfy (Phase 1 default), telegram, discord, web-push (P3)
    ├── availability/        # weekly-rules (Europe/London + London centroids + postcodes.io), calendar & TfL (P3)
    └── connectors/          # mock (P0); trash-nothing, gumtree, craigslist (P1); olio, fb, nextdoor (P3)
```

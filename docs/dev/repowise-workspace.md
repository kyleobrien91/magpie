# Repowise Workspace Setup & Agent Operations

Verified against the live local systemd units, `~/.cloudflared/config.yml`, Cloudflare Access configuration, and a live MCP `initialize` probe on **2026-12-28**.

## 1. Service Topology (Single Keyless Instance)

Repowise runs in **workspace mode** rooted at `~/repos` (`~/.repowise-workspace.yaml` with `magpie` as primary repo):

| Unit | State | Port(s) | Purpose |
| --- | --- | --- | --- |
| `repowise-local.service` | **enabled / active** | UI `127.0.0.1:3001`, API `127.0.0.1:7339` | Sole dashboard + API server (keyless). `WorkingDirectory=~/repos`, `REPOWISE_EMBEDDER=fastembed`, `REPOWISE_CORS_ORIGINS=https://repowise.mindspaces.online`, `--no-open`. |
| `repowise-mcp.service` | **enabled / active** | `127.0.0.1:7340` | Remote Streamable HTTP MCP server (`repowise mcp ~/repos --transport streamable-http --host 127.0.0.1 --port 7340`). Loads `~/.config/repowise/repowise.env` for `REPOWISE_API_KEY`, pins `REPOWISE_EMBEDDER=fastembed`. |
| `repowise-watch.service` | **enabled / active** | — | Live workspace indexer (`repowise watch --workspace --index-only` from `~/repos`, `REPOWISE_EMBEDDER=fastembed`) so uncommitted changes reach the index automatically. |
| `repowise-tunnel.service` | **enabled / active** | — | Runs `cloudflared` tunnel for `repowise.mindspaces.online`. `Wants=`/`After=` target `repowise-local.service` and `repowise-mcp.service`. |
| `repowise.service` | **disabled / inactive** | *(retired: `3000`/`7338`)* | Legacy keyed dashboard instance. **Stopped and disabled — do not restart.** |

> **Important:** `repowise-tunnel.service` previously listed `Wants=repowise.service`, which resurrected the legacy keyed instance on tunnel restarts. It now depends only on `repowise-local.service` and `repowise-mcp.service`.

## 2. Authentication & Cloudflare Access

- **Cloudflare Access** is the auth layer in front of `https://repowise.mindspaces.online`:
  - Owner email allow policy (browser dashboard access).
  - `muse` service-token (`non_identity`) policy (programmatic remote MCP access).
- The dashboard (`repowise-local.service`) itself runs **keyless** behind Cloudflare Access.

## 3. Cloudflare Tunnel Ingress (`~/.cloudflared/config.yml`)

Ingress routes for `repowise.mindspaces.online`:

- `^/mcp(/.*)?$` → `http://localhost:7340` with `originRequest.httpHostHeader: "localhost:7340"`
- Catch-all (`repowise.mindspaces.online`) → `http://localhost:3001` with `originRequest.httpHostHeader: "localhost:3001"`
- Fallback → `http_status:404`

> **Do not change the `localhost:<port>` `httpHostHeader` settings.** They are load-bearing: sending the public hostname (`repowise.mindspaces.online`) causes Repowise's keyless guard to return `403 Forbidden` (*"This server has no API key, so it answers only its own web UI and local tools"*) on the UI's own API calls.

## 4. MCP Access (Local stdio vs. Remote Streamable HTTP)

- **Local agents (preferred):** Use **stdio** in workspace mode (`repowise mcp ~/repos --transport stdio`), configured at user level (e.g., `~/.config/opencode/opencode.json`). Do not add repo-local Repowise MCP entries to `opencode.jsonc` or `.vscode/mcp.json`.
- **Remote MCP (`https://repowise.mindspaces.online/mcp`):** Live via `repowise-mcp.service` (`127.0.0.1:7340`). Requests require **both**:
  1. Cloudflare Access service-token headers (`CF-Access-Client-Id` and `CF-Access-Client-Secret`), and
  2. `Authorization: Bearer $REPOWISE_API_KEY` (from `~/.config/repowise/repowise.env`).

## 5. Indexing & Sync Safety

- Uncommitted edits are indexed continuously by `repowise-watch.service` (`--workspace --index-only`).
- Committed changes are synced by the repository's `.git/hooks/post-commit`, `post-merge`, and `post-rewrite` hooks.
- **Never trigger a keyless Sync without `REPOWISE_EMBEDDER=fastembed` pinned.**

## 6. Mandatory Agent Workflow & Per-Slice Gates

### Before Dispatching Any Task / Slice
1. Query Repowise first (`get_answer`, `search_codebase`, `get_context`) before `grep`/`find`/reading files.
2. Include cited files (using absolute repo paths), symbols, and constraints in the subagent brief.
3. Verify OpenCode's user-level MCP config (`~/.config/opencode/opencode.json`) lists `repowise` (stdio, workspace mode) before dispatching.
4. Include this block verbatim in every subagent brief:
   > Repowise is mandatory. Before searching or reading files, call a Repowise MCP tool first (get_answer for how/where/why, search_codebase for an identifier, get_context for callers/files). Open a cited file only for lines Repowise did not show; skip grep when it marks a list complete. Run noisy commands (tests, builds, git) via `repowise distill <cmd>` and use `repowise expand <ref>` for omitted output. If Repowise is unavailable, stop and report that instead of falling back to blind exploration.

### Per-Slice Gates (Run After Each Merge)
- `repowise health` — no CCN or duplication regressions
- `repowise dead-code` — flag newly orphaned mocks/symbols without silently deleting
- `repowise doc-drift` — check spec vs. code divergence
- Coverage gate (`85/75`, max drop `5`) — enforced per slice
- `repowise decision add` — record every architectural/design choice made in the slice with its reasoning

## 7. Runtime Evidence

`npm run evidence` builds, runs the unit suite with Node's JUnit
reporter (per-test timings into gitignored `.repowise-evidence/junit.xml`),
and ingests it via `repowise evidence add --workload "magpie unit tests"
--class unit_test` at the current HEAD. This populates the Evidence
views (`repowise evidence status`, `repowise evidence tests`) that
otherwise read "None found".

- Run it from the indexed checkout (`~/development/magpie`), not a
  git worktree — Repowise maps entries by checkout path and an
  unindexed worktree has no repository record to attach evidence to.
- `node scripts/repowise-evidence.mjs --skip-ingest` only writes the
  JUnit report (CI, or machines without Repowise); ingest the report
  later from the indexed checkout.
- Re-run after merges that change the suite; evidence from an older
  commit reads as stale and is never re-mapped.

# validator-map / frontend

Web UI consuming the JSON Resolutions emitted by `backend/`. Renders Solana mainnet validators on a map at datacenter granularity so HFT teams can pick a co-location facility.

## Quick start

```bash
pnpm install
pnpm dev          # http://localhost:3000 — proxies to the backend on 127.0.0.1:8080
pnpm build
pnpm lint
```

Set `BACKEND_URL` (default `http://127.0.0.1:8080`), `BACKEND_REVALIDATE_SECONDS` (default `300`), and `BACKEND_API_TOKEN` (matches the backend's `APP_API_TOKEN`; required in prod, optional locally) in `.env.local` to point at a different backend. In production the frontend is deployed on Vercel and `BACKEND_URL` is set to `http://72.61.93.60:8090` (the host that runs the docker-compose backend stack). All three variables are only read from server components (`src/lib/api.ts` is `server-only`), so the URL and token never reach the browser and CORS is not a factor.

## Stack

- **Next.js 16** App Router (`src/app/`) — `force-dynamic` on the index page so server-side filters re-fetch.
- **React 19** + TypeScript.
- **Tailwind v4** + custom CSS variables (palette + design tokens) in `src/app/globals.css`.
- **maplibre-gl** for the world map (light positron OpenFreeMap tiles).
- **server-only** boundary for the backend client (`src/lib/api.ts`).
- `next.config.ts` opts into `output: "standalone"` only when `BUILD_STANDALONE=1` (set by the Dockerfile). Vercel builds skip it because Vercel's runtime expects the default output layout.

## Architecture

- `src/app/page.tsx` — server component, parses `?view=` from `searchParams` to switch between the colocation and decentralization layouts, fetches list / providers / latest scan in parallel, hands to the client shell. Country counts in the decentralization view are derived from the validator list itself in `src/lib/stats.ts`, not from a separate endpoint.
- `src/app/api/validators/[pubkey]/route.ts` — Next route handler proxying the backend's single-validator endpoint with `cache: "no-store"` so the drawer always shows fresh active-ping signals.
- `src/components/DesignShell.tsx` — top-level client shell, owns the selected-validator drawer + colocation candidate state, renders `GridModularShell` (Bento layout) and `ValidatorDetail` (drawer).
- `src/components/shells/GridModularShell.tsx` — the Bento page: hero, stats strip, world map, coverage bands (when a candidate pin is dropped), top facilities, hosting concentration, decentralization view (choropleth + client diversity + concentration thresholds), and the full list. The `?view=` toggle is wired here through a small URL-synced `ViewToggle`.
- `src/components/shells/cells/ProviderConcentration.tsx` — hosting providers ranked by stake share. Renders an explicit "single-operator chain-halt risk" banner above the section when the top provider's stake share crosses 50 %.
- `src/components/ClusterWorldMap.tsx` — maplibre cluster donuts.
- `src/components/ChoroplethWorldMap.tsx` — maplibre country-level choropleth used in the decentralization view.
- `src/components/ValidatorDetail.tsx` — drawer; lazily fetches the full record (with `signals` audit + active-ping table).
- `src/lib/api.ts` — the only place that talks to the backend. Normalises `stake_lamports` from string → number at the boundary.
- `src/lib/stats.ts` — colocation-band math, datacenter / city rollups, formatters.
- `src/lib/geo.ts` — country code/name helpers.
- `src/lib/countryNumeric.ts` — ISO-3166 numeric ↔ alpha-2 lookup table for the choropleth's GeoJSON join.

## Patterns

- **Server-side fetch on initial render**, client-side fetch (`/api/validators/[pubkey]`) on drawer open. The list endpoint deliberately strips `signals`; the drawer fills them in.
- **`stake_lamports` always crosses the wire as a string** (top mainnet validators exceed JS `Number.MAX_SAFE_INTEGER`). Convert to `number` once in `api.ts::normalizeValidator`. Downstream code keeps using `number`.
- **View state lives in the URL**, not React state — `ViewToggle` updates `?view=`, the server component re-runs. Same convention applies to any future filter UI: push through the URL, don't reach for `useState`.
- **Confidence colour tiers** live as CSS variables (`--confidence-{datacenter,city,country,unknown}`); both `ConfidenceBadge.tsx` and the map markers reference them.

## Don't do

- Don't import `src/lib/api.ts` from a client component — it's `server-only`. Use the route handler instead.
- Don't pass the raw backend URL to a client — proxy through Next.
- Don't reach for `useState` to track filter / view state — push it through the URL so server-side data loading stays consistent.

## Working in this folder

- All commands run from `frontend/`. Do not `cd ..` for build tooling.
- Backend ↔ frontend contract: backend writes JSON, frontend reads it. No shared build, no codegen across the boundary.
- Package manager: pnpm (lockfile is the source of truth). The Docker build pins `pnpm@10` and uses `--ignore-workspace` because `pnpm-workspace.yaml` carries only `ignoredBuiltDependencies` here, not a real workspace.

## Skills, plugins & MCP servers

This folder ships a project-local config (`.claude/settings.json` + `.mcp.json`) that pins the toolchain below. They are all available the moment you open Claude Code in `frontend/`.

### `vercel-react-best-practices` (skill, global)

Vercel Engineering's perf playbook for React/Next.js: data fetching, RSC vs client, `Suspense`, caching, bundle hygiene.

- **Auto-triggers** on tasks that touch React components, Next.js pages/routes, data fetching, bundle size, or perf.
- **Manual call:** describe the work — e.g. "review this RSC for waterfall fetches" — and the skill activates.

### `web-design-guidelines` (skill, global)

Audits UI code against Web Interface Guidelines (a11y, UX, visual quality).

- **Trigger phrases:** "review my UI", "check accessibility", "audit design", "review UX".

### `context7` (plugin, enabled in `.claude/settings.json`)

Live docs fetcher for libs/frameworks (Next.js, React, Tailwind, shadcn/ui, TanStack, Zod, …). Always more current than training data.

- **Use it whenever** writing or debugging library-specific code (App Router conventions, server actions API, Tailwind v4 syntax, …).
- **Don't use it** for general programming concepts, refactoring, or business-logic debugging — read the local code instead.
- Tools: `mcp__plugin_context7_context7__resolve-library-id`, `…__query-docs`.

### `chrome-devtools` (MCP, scoped via `.mcp.json`)

Drives a real Chrome instance — screenshots, DOM snapshots, console, network, Lighthouse, performance traces.

- **Required** for finishing any UI/frontend task: per repo rules, "if you can't test the UI, say so explicitly rather than claiming success".
- **Golden-path checklist** before declaring a UI feature done:
  1. `pnpm dev`, then `mcp__chrome-devtools__new_page` → navigate to the route.
  2. `take_snapshot` + `take_screenshot` to verify render.
  3. `list_console_messages` — fail on any error.
  4. `list_network_requests` — fail on 4xx/5xx for app routes.
  5. `lighthouse_audit` on the touched route if perf or a11y was the goal.

### `impeccable` (plugin — install once, then enabled per-project)

23 commands for opinionated frontend design fluency: `/impeccable polish`, `/audit`, `/critique`, `/shape`, `/teach`, `/craft`, `/live`, etc.

**Install (one-time, user scope):**

```
/plugin marketplace add pbakaus/impeccable
/plugin install impeccable@impeccable
```

After install, the `impeccable@impeccable` entry in `.claude/settings.json` activates it automatically when working in this folder. Verify with `/plugin list`.

**Workflow:**
- `/impeccable teach` — once per session, after a redesign or new component library, to set design context.
- `/impeccable craft "<brief>"` — generate a component from a design brief.
- `/impeccable audit` — pre-commit scan for design anti-patterns.
- `/impeccable polish` — tighten spacing, typography, motion on a finished component.
- `/impeccable critique` — second-opinion review before PR.
- `/impeccable live` (alpha) — iterate visually in a browser.

Pin the ones you use most: `/impeccable pin audit` exposes `/audit` as a top-level shortcut.

## Files in this folder

- `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `tsconfig.json`, `next.config.ts`, `eslint.config.mjs`, `postcss.config.mjs` — toolchain.
- `Dockerfile`, `.dockerignore` — production image build (Node 22 + pnpm 10 → Next.js standalone).
- `src/app/` — App Router pages + API route handlers + global styles.
- `src/components/` — UI: `DesignShell`, `shells/GridModularShell`, `ClusterWorldMap`, `ChoroplethWorldMap`, `ValidatorDetail`, `ConfidenceBadge`.
- `src/lib/` — `api.ts` (server-only backend client), `types.ts` (mirror of backend domain), `stats.ts` (rollups + formatters), `geo.ts` (country code/name helpers), `countryNumeric.ts` (ISO-3166 numeric ↔ alpha-2 join table for the choropleth).
- `.claude/settings.json` — enables `context7` + `impeccable` plugins and the `chrome-devtools` MCP server.
- `.mcp.json` — project-scoped declaration of the `chrome-devtools` MCP server.
- `CLAUDE.md` — this file.

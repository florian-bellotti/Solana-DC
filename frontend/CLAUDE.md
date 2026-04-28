# validator-map / frontend

Web UI consuming the JSON Resolutions emitted by `backend/`. Renders Solana mainnet validators on a map at datacenter granularity so HFT teams can pick a co-location facility.

> The frontend is **not yet scaffolded**. Stack is reserved for Next.js (App Router) + TypeScript + Tailwind. Adjust this doc once `pnpm create next-app` runs.

## Working in this folder

- All commands run from `frontend/`. Do not `cd ..` for build tooling.
- Backend ↔ frontend contract: backend writes JSON, frontend reads it. No shared build, no codegen across the boundary.
- Package manager: pnpm (lockfile is the source of truth).

## Skills, plugins & MCP servers

This folder ships a project-local config (`.claude/settings.json` + `.mcp.json`) that pins the toolchain below. They are all available the moment you open Claude Code in `frontend/`.

### 1. `vercel-react-best-practices` (skill, global)

Vercel Engineering's perf playbook for React/Next.js: data fetching, RSC vs client, `Suspense`, caching, bundle hygiene.

- **Auto-triggers** on tasks that touch React components, Next.js pages/routes, data fetching, bundle size, or perf.
- **Manual call:** describe the work — e.g. "review this RSC for waterfall fetches" — and the skill activates.
- **Use it before** committing any new route, server action, or `use client` boundary.

### 2. `web-design-guidelines` (skill, global)

Audits UI code against Web Interface Guidelines (a11y, UX, visual quality).

- **Trigger phrases:** "review my UI", "check accessibility", "audit design", "review UX".
- **Use it after** Impeccable's polish pass and before merging — catches a11y regressions Impeccable doesn't enforce.

### 3. `context7` (plugin, enabled in `.claude/settings.json`)

Live docs fetcher for libs/frameworks (Next.js, React, Tailwind, shadcn/ui, TanStack, Zod, etc.). Always more current than training data.

- **Use it whenever** writing or debugging library-specific code (App Router conventions, server actions API, Tailwind v4 syntax, …).
- **Don't use it** for general programming concepts, refactoring, or business-logic debugging — read the local code instead.
- Tools: `mcp__plugin_context7_context7__resolve-library-id`, `…__query-docs`.

### 4. `chrome-devtools` (MCP, scoped via `.mcp.json`)

Drives a real Chrome instance — screenshots, DOM snapshots, console, network, Lighthouse, performance traces.

- **Required** for finishing any UI/frontend task: per repo rules, "if you can't test the UI, say so explicitly rather than claiming success".
- **Golden-path checklist** before declaring a UI feature done:
  1. `pnpm dev`, then `mcp__chrome-devtools__new_page` → navigate to the route.
  2. `take_snapshot` + `take_screenshot` to verify render.
  3. `list_console_messages` — fail on any error.
  4. `list_network_requests` — fail on 4xx/5xx for app routes.
  5. `lighthouse_audit` on the touched route if perf or a11y was the goal.

### 5. `impeccable` (plugin — install once, then enabled per-project)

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

## Recommended sequencing on a UI task

1. `context7` — pull current docs for any lib touched.
2. `/impeccable craft` or hand-write the component.
3. `vercel-react-best-practices` — perf pass (RSC boundaries, fetch waterfalls, bundle).
4. `/impeccable polish` + `/impeccable critique` — design pass.
5. `chrome-devtools` — run it, snapshot it, check console + network + Lighthouse.
6. `web-design-guidelines` — final a11y/UX audit.

## Files in this folder

- `.claude/settings.json` — enables `context7` + `impeccable` plugins and the `chrome-devtools` MCP server for this project. Permissions allow the standard pnpm dev loop without prompts.
- `.mcp.json` — project-scoped declaration of the `chrome-devtools` MCP server (mirrors the user-level one so the project is self-contained).
- `CLAUDE.md` — this file.

## Status

Empty placeholder. Next step: scaffold with `pnpm create next-app@latest . --ts --app --tailwind --eslint`, then update the "Working in this folder" section with concrete commands and the data-loading strategy for the backend JSON.

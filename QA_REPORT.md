# QA Report — validator-map (full project)

**Date:** 2026-04-29
**Round:** Full-project audit (backend + frontend)
**Scope:** `backend/` (Rust workspace, 5 crates) + `frontend/` (Next.js 16 + React 19 + Tailwind v4 + maplibre-gl)

---

## Scores

| Criterion | Score | Notes |
|-----------|-------|-------|
| Product Depth | 8/10 | Backend pipeline deep (Phase 1 enrichers, Phase 2 dual ping backends, split-deployment, registrar-mismatch verify, weighted centroid). Frontend bento is rich (hero, ring chart, coverage bands, nearest list, providers concentration, validator drawer). But `Filters.tsx` and `WorldMap.tsx` are dead-code leftovers from a refactor → product surface narrower than the components on disk suggest. |
| Functionality | 4/10 | **Frontend production build is broken** (missing import → HTTP 500 after dev reload). ESLint fails with one error. Backend builds, all 60 tests pass, all six API endpoints respond correctly against a populated DB (756 validators). |
| Visual Design | 9/10 | Distinctive Bento with cream/yellow/cobalt/mint palette, vm-display font, custom DotPattern, ring/donut charts, hosting-concentration bar list. Intentional, polished, memorable. (Confirmed on rendered screenshots before HMR collapse.) |
| Code Quality | 6/10 | 1 ESLint error, 1 ESLint warning, 2 unused-vars warnings, 2 clippy `manual_clamp` warnings, 2 `cargo +nightly fmt --check` diffs, dead `WorldMap.tsx` (494 lines) and `Filters.tsx` (102 lines), stale CLAUDE.md / claude-progress.md docs. |

---

## Feature-by-Feature Testing

### Backend — workspace & build

| Testable Behavior | Result | Details |
|-------------------|--------|---------|
| `cargo build --all` succeeds | PASS | 5 crates compile, 2 binaries (`validator-map-scanner`, `validator-map-api`). |
| `cargo test --all` succeeds | PASS | **60** tests pass: 53 in `validator-map-pipeline` + 7 in `validator-map-storage`. |
| `cargo clippy --all` clean | FAIL (LOW) | 2 `manual_clamp` warnings: `crates/validator-map-pipeline/src/measurement/adaptive.rs:82`, `…/adaptive_globalping.rs:38` — replace `.max(50.0).min(MAX_NARROW_RADIUS_KM)` with `.clamp(50.0, MAX_NARROW_RADIUS_KM)`. |
| `cargo +nightly fmt --check` clean | FAIL (LOW) | Drift in `crates/validator-map-pipeline/src/resolver/mod.rs:824` (vec literal needs multi-line) and `crates/validator-map-storage/src/validators.rs:251` (extra blank line). |

### Backend — pipeline (Phase 1)

| Testable Behavior | Result | Details |
|-------------------|--------|---------|
| Source filters non-staked nodes (gossip-only) | PASS | Live API returns 756 validators, vs ~5k cluster nodes. |
| rDNS / iptoasn / RDAP / GeoIP / PeeringDB / cloud-ranges enrichers wired | PASS | All variants present in `Signal` enum; resolver consumes them; `cache/` populated (`iptoasn/`, `rdap/`, `peeringdb/`, `cloud-ranges/`, `GeoLite2-{ASN,City}.mmdb`). |
| Per-IP enrichment + role-tagged signals | PASS | `IpRole` (`gossip`/`tpu`/`rpc`) plumbed through `Rdns`, `CloudRange`, `GeoIpCity`. `EnrichmentByRole` + `Pipeline::enrichers.run_per_role` confirmed. |
| Split-deployment detection (TPU≠gossip city) | PASS | `Location.split_deployment` populated by `resolve_by_role`; covered by `should_prefer_tpu_location_over_gossip_when_both_resolve` and 2 other tests. |
| GeoIP lat/lon → nearest-city promotion within 75 km | PASS | `should_promote_to_city_when_geoip_has_lat_lon_but_null_city` (Toronto case) + `should_stay_country_when_geoip_lat_lon_far_from_any_known_city` (Greenland). |

### Backend — pipeline (Phase 2)

| Testable Behavior | Result | Details |
|-------------------|--------|---------|
| RIPE Atlas backend (adaptive narrowing, anchor registry) | PASS | `pipeline::measurement::ripe_atlas` + `adaptive::adaptive_locate`; `AnchorRegistry::load_or_refresh` cached 7 days. Subcommand `disambiguate --backend ripe-atlas` plumbed end-to-end. |
| Globalping backend (curated metro pool, free-tier auth) | PASS | `pipeline::measurement::globalping` + `adaptive_globalping_locate`. Subcommand wired. |
| `--verify-city` mode (registrar mismatch) | PASS | `has_registrar_geoip_mismatch` filter in `scanner/main.rs:334`; promotes confidence to 0.70 on override per spec. |
| `--pubkey` single-target debug mode | PASS | `CandidateSelection::Pubkey` short-circuits tier filter (`scanner/main.rs:303`). |
| Active-ping override > 200 km, same-metro suppression | PASS | `should_override_geoip_city_when_active_probe_far_and_fast` (London → NYC) + `should_not_override_newark_with_new_york_when_same_metro` + `should_treat_frankfurt_am_main_and_frankfurt_as_same_city`. |
| Weighted-centroid trilateration (≥3 probes within 25 ms) | PASS | `should_use_weighted_centroid_when_three_probes_close`. |
| `Signal::ActivePingLatency` with `source` field + legacy alias | PASS | `#[serde(alias = "ripe_atlas_latency")]` + `default_active_ping_source` keep older rows readable. |
| Credit math: 6 cr/probe (3-packet ping) | PASS | `PING_CREDITS_PER_PROBE: u64 = 6` in `scanner/main.rs:275` matches the live RIPE response noted in commit `b2af163`. |

### Backend — storage

| Testable Behavior | Result | Details |
|-------------------|--------|---------|
| `validators` schema + 4 indexes | PASS | Migrations applied; `delete_stale_since` evicts on cutoff or zero stake. |
| `stake_lamports` JSON-serialised as string | PASS | `u64_as_string` Serde helper applied to `Validator::stake_lamports`, `StoredValidator::stake_lamports`, `ProviderStake::stake_lamports`, `ProviderListResponse::total_stake_lamports`. Live API returns `"15237403753639879"`. |
| `providers()` aggregate (delinquent excluded, sorted by stake) | PASS | `WHERE delinquent = 0 AND json_extract(...$.asn.org) IS NOT NULL` confirmed; ranked TERASWITCH 59.37%, OVH 5.42%, ALLNODES 4.44%. |

### Backend — API (`validator-map-api`)

| Testable Behavior | Result | Details |
|-------------------|--------|---------|
| `GET /v1/health` → 200 | PASS | `{"status":"ok"}` |
| `GET /v1/validators` returns full list, stake-desc, omits `signals` | PASS | 756 items, monotonic-DESC, items have `"signals":[]`. |
| `?limit`, `?offset`, `?min_confidence`, `?country`, `?city` filters | PASS | `push_where`/`bind_where` plumbed through `list`/`count`. |
| `?tier=invalid` → 400 | PASS | `{"error":"invalid tier \"zzz\"; expected one of datacenter\|city\|country\|unknown"}` returned with HTTP 400. |
| `?tier=` empty ignored (200, full list) | PASS | `.filter(\|s\| !s.is_empty())` short-circuits. |
| `GET /v1/validators/:pubkey` returns full record incl. `signals` | PASS | `by_pubkey()` selects `signals_json`; 404 on unknown pubkey. |
| `GET /v1/scans/latest` returns the latest run | PASS | id=13, started 09:47:40 finished 09:47:50, 756 validators, 0 errors. |
| `GET /v1/locations/countries` | PASS | DE 170, NL 147, US 133… |
| `GET /v1/locations/providers` with `total_stake_lamports` (string) | PASS | TERASWITCH `253497279401988941` validators=449. |
| Bound to `127.0.0.1:8080` | PASS | Profile config, no CORS/auth (per spec). |

### Frontend — build & lint

| Testable Behavior | Result | Details |
|-------------------|--------|---------|
| `pnpm build` succeeds (clean) | **FAIL (CRITICAL)** | Module-not-found: `./src/components/shells/GridModularShell.tsx:3` imports `'../ClusterWorldMap'` but `frontend/src/components/ClusterWorldMap.tsx` is deleted (`git status` reports `deleted: …`). Production build aborts. The earlier "✓ Compiled" build passed only because the file was still on disk during that build; subsequent `pnpm build` after deletion fails reproducibly. |
| `pnpm lint` clean | **FAIL (HIGH)** | `react-hooks/set-state-in-effect` error at `frontend/src/components/ValidatorDetail.tsx:105` — `setEnriching(true)` called synchronously in an effect. ESLint exits non-zero. |
| Type-check via `tsc` (during build) | PASS (when ClusterWorldMap exists) | `tsconfig.tsbuildinfo` was stale on first run causing a phantom "Expected 3 arguments, but got 2" error; clean rebuild passes when the file is present. |

### Frontend — runtime UI (snapshots taken before HMR collapse)

| Testable Behavior | Result | Details |
|-------------------|--------|---------|
| Hero bento renders ("Find your spot next to the stake") | PASS | Yellow highlight on "next to". 426.99M SOL across 756 validators. |
| Datacenter share ring (21.80% pinned) | PASS | RingChart on cobalt cell. |
| 4-tile small-stat strip (datacenters / countries / top facility / top-N cum) | PASS | 34 datacenters · 27 countries · 5.01% top-facility · 20.14% top-9 cum. |
| World map with cluster donuts + labels | PASS | Frankfurt 57%, NY 12%, Tokyo 10%, Singapore 3.6%, São Paulo 0.86%… 15 clusters · 0 stacks · 3 singletons rendered at zoom 1. |
| Map legend (datacenter / city / country / unknown) | PASS | Visible at footer of the map cell. |
| Top facilities cells (rank, city, share, cumulative) | PASS | 9 datacenters, 165 Halsey 5.01% / Equinix TR1 4.02% / Iron Mountain Frankfurt 2.18% / Digital Realty EWR 2.05% / AWS eu-central-1 1.88% / Equinix SK3 1.63% / Equinix AM4 1.49% / AWS us-west-2 1.23% / Scala SGRUSPO2 0.64%. |
| Hosting concentration banner > 50 % share | PASS | TERASWITCH 59.37% rendered on yellow alert tile (threshold logic in `GridModularShell.tsx:859`). |
| Provider concentration table (top 6 with bars) | PASS | OVH 5.42% / ALLNODES 4.44% / CHERRYSERVERS1-AS 4.38% / LATITUDE-SH 4.37% / AS-GLXY-DIGITAL 3.51%. |
| All-validators list (756, sorted by stake) | PASS | First row Fd7…69Nk Equinix TR1 Toronto 3.5686% 15.24M SOL. |
| `?tier=` / `?country=` URL filters parsed | PASS (logic exists) | `parseFilters` validates tier whitelist, threads to `listValidators` which forwards to backend. |
| **Filters UI controls visible** | **FAIL (HIGH)** | `Filters.tsx` exists (102 lines, country + tier dropdowns) but is **never imported** by any rendered component. URL filtering works only via manual query-string editing. |
| Click validator row → drawer opens | UNVERIFIED | Could not test: dev server collapsed to HTTP 500 after the file deletion landed mid-session. |
| `/api/validators/[pubkey]` route handler proxies backend | PASS (static analysis) | `frontend/src/app/api/validators/[pubkey]/route.ts` validates pubkey length ≥ 32, calls `getValidator`, 404/400 path covered. |
| Persistence on refresh | UNVERIFIED | Same blocker as above. |

### Documentation

| Testable Behavior | Result | Details |
|-------------------|--------|---------|
| `CLAUDE.md` (root) reflects current status | FAIL (LOW) | Lines 24–27 still claim "Backend MVP scaffolding: workspace + 3 crates compile" and "Frontend: empty placeholder" — both ~5 phases out of date. |
| `frontend/CLAUDE.md` reflects current status | FAIL (LOW) | Header banner still says "The frontend is **not yet scaffolded**", and the "Files in this folder" list omits the `src/`, `package.json`, `next.config.ts`, `pnpm-lock.yaml`, etc. that are obviously committed now. |
| `backend/CLAUDE.md` test count matches reality | FAIL (LOW) | Line 224 says "20 unit + 7 storage integration tests"; actual is **53 + 7 = 60**. (Round-1 progress doc lists 27, also stale.) |
| `backend/claude-progress.md` reflects current phase | INFO | Last entry is Phase 2 (RIPE Atlas) on 2026-04-28. Recent commits — Phase 2 v2 (adaptive multi-pass), per-IP resolver, Globalping backend, Bento-only refactor — aren't logged. Not a defect, but the progress log lags reality. |

---

## Bugs Found (sorted by severity)

1. **[CRITICAL]** Frontend production build is broken — `ClusterWorldMap` deleted but still imported.
   - **Repro:** `cd frontend && pnpm build`
   - **Output:** `./src/components/shells/GridModularShell.tsx:3:1  Module not found: Can't resolve '../ClusterWorldMap'`
   - **Cause:** `frontend/src/components/ClusterWorldMap.tsx` is deleted (`git status: deleted: frontend/src/components/ClusterWorldMap.tsx`), but `GridModularShell.tsx:3` still does `import { ClusterWorldMap } from "../ClusterWorldMap";`. Dev server returns HTTP 500 after first reload — early screenshots succeeded only because of stale HMR.
   - **Fix:** Either restore `ClusterWorldMap.tsx` (`git restore frontend/src/components/ClusterWorldMap.tsx`) or replace the import with the still-present `WorldMap` (and adapt props). Right now it cannot ship.

2. **[HIGH]** ESLint fails — `setState` synchronously called inside an effect.
   - **File:** `frontend/src/components/ValidatorDetail.tsx:105`
   - **Repro:** `cd frontend && pnpm lint`
   - **Output:** `error: react-hooks/set-state-in-effect — Avoid calling setState() directly within an effect`
   - **Fix:** Lift `setEnriching(true)` out of the effect or move the request behind a transition; also addresses the related warning at line 135 about `signalsRaw` deps.

3. **[HIGH]** Filters UI is unreachable — `Filters.tsx` exists but is never rendered.
   - **Files:** `frontend/src/components/Filters.tsx` (102 lines), only consumer would be `DesignShell` or `GridModularShell`. `grep -rn "from.*Filters" src/` returns zero hits.
   - **Impact:** Spec lists country and tier filtering as a user-facing feature; right now users have to edit `?country=` / `?tier=` in the URL bar. Either delete `Filters.tsx` (and update spec) or wire it back into the shell header.

4. **[HIGH]** Dead code — `WorldMap.tsx` (494 lines) is unused.
   - `grep -rn "from.*WorldMap" src/` returns zero hits. The d3-based map appears to have been replaced by the deleted `ClusterWorldMap` (maplibre). Either delete `WorldMap.tsx` or, given bug #1, restore it as the rendered component.

5. **[MEDIUM]** Two unused destructured props in `GridModularShell`.
   - `frontend/src/components/shells/GridModularShell.tsx:31` (`countries`) and `:34` (`filters`). Both still flow from `page.tsx` → `DesignShell` → `GridModularShell` but the bento layout no longer references them. ESLint warning. Drop them or use them.

6. **[MEDIUM]** `cargo clippy --all` — two `manual_clamp` warnings.
   - `backend/crates/validator-map-pipeline/src/measurement/adaptive.rs:82`
   - `backend/crates/validator-map-pipeline/src/measurement/adaptive_globalping.rs:38`
   - **Fix:** replace `.max(50.0).min(MAX_NARROW_RADIUS_KM)` with `.clamp(50.0, MAX_NARROW_RADIUS_KM)`.

7. **[MEDIUM]** `cargo +nightly fmt --check` — two diffs.
   - `backend/crates/validator-map-pipeline/src/resolver/mod.rs:824` (vec literal not split)
   - `backend/crates/validator-map-storage/src/validators.rs:251` (stray blank line)

8. **[MEDIUM]** `useMemo` dependency lint warning in ValidatorDetail.
   - `frontend/src/components/ValidatorDetail.tsx:135` — `signalsRaw` is a logical expression created on every render, breaking `useMemo` invalidation guarantees.

9. **[LOW]** Doc drift — root `CLAUDE.md` claims "3 crates compile" + "frontend empty placeholder"; backend `CLAUDE.md` says "20 unit + 7 storage tests"; `frontend/CLAUDE.md` says "not yet scaffolded".

10. **[LOW]** `backend/claude-progress.md` stops at Phase 2 (2026-04-28). The four subsequent commits (Phase 2 v2, per-IP resolver, ping-credit fix, Bento refactor) aren't logged.

---

## FAIL/PASS Checklist

- [ ] Zero CRITICAL bugs? → **FAIL** (bug #1)
- [ ] Zero HIGH bugs? → **FAIL** (bugs #2, #3, #4)
- [ ] No stubs or placeholders? → PASS (no fake-but-empty implementations; the dead components are real code, just disconnected)
- [ ] Product Depth ≥ 9? → **FAIL** (8/10 — abandoned `Filters` and `WorldMap` reduce delivered surface)
- [ ] Functionality ≥ 9? → **FAIL** (4/10 — frontend production build does not succeed)
- [ ] Visual Design ≥ 9? → PASS (9/10)
- [ ] Code Quality ≥ 9? → **FAIL** (6/10 — ESLint error, clippy + fmt drift, dead code)
- [ ] Required tests present? → PASS (60 backend tests, all passing; spec doesn't mandate frontend tests)

---

## Summary

The backend is in great shape: every Phase-1 enricher is wired, both Phase-2 ping backends ship, the resolver's GeoIP-override / weighted-centroid / split-deployment logic is covered by unit tests, and all six API endpoints respond correctly against a populated 756-validator DB. The frontend's bento design is genuinely good — distinctive palette, hero typography, ring/donut visualisations, hosting-concentration tile that auto-alerts above 50 % share — and the rendered output (captured before the in-session deletion landed) matches the design language the codebase aims for.

But the project ships in a broken state: `frontend/src/components/ClusterWorldMap.tsx` is deleted while `GridModularShell.tsx:3` still imports it, so `pnpm build` fails and the dev server returns HTTP 500 after any recompile. ESLint also refuses with one `react-hooks/set-state-in-effect` error. `Filters.tsx` and `WorldMap.tsx` are 600 lines of orphaned code from a refactor that wasn't finished.

## VERDICT: **FAIL**

Three independent reasons each force a FAIL: a CRITICAL build break, three HIGH-severity issues (lint failure + two pieces of dead code that block declared features), and four of the seven scoring criteria below the 9/10 threshold.

---

## Required Fixes (ordered)

1. **Restore or replace the world-map component.** Either `git restore frontend/src/components/ClusterWorldMap.tsx`, or change `frontend/src/components/shells/GridModularShell.tsx:3` to import `WorldMap` from `../WorldMap` (and adapt the prop interface — `WorldMap` doesn't take `metric` toggle state). After the fix, `pnpm build` must exit 0 and `curl -s http://localhost:3000/` must return HTML containing the bento markers.

2. **Fix the ESLint error in ValidatorDetail.** In `frontend/src/components/ValidatorDetail.tsx:102-120`, restructure the effect so `setEnriching(true)` is moved out of the effect body (or guard it behind a ref so it doesn't re-trigger). Resolve the related `signalsRaw`/`useMemo` warning at line 135 by either inlining the expression inside the memo or memoising `signalsRaw` first.

3. **Decide the fate of `Filters.tsx` and `WorldMap.tsx`.** If filters belong in the UI (spec implies they do — country and tier filters on `/v1/validators`), import `<Filters />` somewhere in `GridModularShell` near the all-validators list. If they don't, delete both files and update `frontend/CLAUDE.md` accordingly.

4. **Drop or use the destructured props** in `GridModularShell.tsx:31,34`: remove `countries` and `filters` from the destructure (and the `ShellProps` interface if no other shell needs them).

5. **Resolve clippy + fmt drift.**
   - `crates/validator-map-pipeline/src/measurement/adaptive.rs:82` and `adaptive_globalping.rs:38` → use `.clamp(50.0, MAX_NARROW_RADIUS_KM)`.
   - Run `cargo +nightly fmt` and commit the resulting diff (resolver test list, validators.rs whitespace).

6. **Update the docs.** Root `CLAUDE.md` "Status" section, `frontend/CLAUDE.md` header + Files list, `backend/CLAUDE.md` test count (60). Optionally append a Phase 2 v2 / per-IP / Globalping / Bento entry to `backend/claude-progress.md`.

After these land, re-run `cargo build --all && cargo test --all && cargo clippy --all && cargo +nightly fmt --check` and `cd frontend && pnpm build && pnpm lint`. All six commands must exit 0 before the next QA pass.

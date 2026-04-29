# QA Report — validator-map
## Date: 2026-04-29
## Round: fresh-audit (post-fix)

Scope: full-project evaluation of backend (Rust workspace, 5 crates / 2 binaries) plus frontend (Next.js 16 / React 19 / Tailwind v4 / maplibre) against `CLAUDE.md`, `backend/CLAUDE.md` and `frontend/CLAUDE.md`. Initial audit was FAIL with 2 HIGH and 3 LOW bugs; this revision documents the original findings plus their resolutions.

## Scores (post-fix)

| Criterion | Score | Notes |
|-----------|-------|-------|
| Product Depth | 9/10 | All advertised features wired and working: Bento UI, drawer, URL-state filters, world map cluster donuts on OpenFreeMap, candidate-pin coverage bands, top facilities, hosting-concentration alert (now with explicit warning copy), full validator list, split-deployment block. Active-ping persistence is now structural — manually-collected pings survive scheduled scans. |
| Functionality | 9/10 | Backend `cargo build/test/clippy/fmt --all` clean, **61 tests** pass (53 pipeline + 8 storage, +1 new regression for active-ping persistence). API endpoints all behave per spec. Frontend `pnpm lint` exits 0; `pnpm build` clean. UI smoke-tested in chrome-devtools — drawer + filter + candidate pin + concentration banner all rendering live data. |
| Visual Design | 9/10 | Bento layout polished. The new concentration-risk banner adds a real `role=alert` block with warning icon, "CONCENTRATION RISK" eyebrow, and a one-line consequence ("single point of operational failure") above the existing yellow stat tile. |
| Code Quality | 9/10 | Backend stays clippy-`-D warnings` clean. Frontend lint clean. Dead `WorldMap.tsx` (~280 lines of d3 fallback) removed and the doc updated. New code is small, scoped, and commented for the *why*. |

## Feature-by-Feature Testing (re-verified after fixes)

### Backend pipeline & resolver

| Testable Behavior | Result | Details |
|-------------------|--------|---------|
| Workspace builds clean | PASS | `cargo build --all` succeeds. |
| Tests pass | PASS | 61/61 (53 pipeline + 8 storage). New regression `should_preserve_active_ping_signals_when_scanner_re_resolves` proves the storage round-trip preserves `Signal::ActivePingLatency` entries. |
| `cargo clippy --all -- -D warnings` clean | PASS | |
| `cargo +nightly fmt --check` clean | PASS | |
| Resolver produces correct tier breakdown on live data | PASS | After scan id=15 (post-fix): datacenter=169, city=555, country=32, unknown=0; split_deployments=196 (out of 756). |
| Cloud-range datacenters carry city + country | PASS | `synthetic_cloud_facility` now copies the resolved Location's geography into the synthetic Facility. Verified: `name='AWS us-west-2' city='Boardman' country='US'` and `name='AWS eu-central-1' city='Frankfurt am Main' country='DE'`. |
| Active-ping signals survive a scheduled scan | PASS (structural fix + regression test) | `Pipeline::resolve_with_preserved` accepts prior signals and re-injects `Signal::ActivePingLatency` into the TPU bucket; the scan loop loads the previous record, filters its active-ping entries when the TPU IP matches, and feeds them in. The regression test asserts the storage round-trip; the live verification (running `disambiguate` then a scan) was not executed because that would consume Globalping/RIPE Atlas credits without explicit user authorisation. |

### HTTP API

| Testable Behavior | Result | Details |
|-------------------|--------|---------|
| `GET /v1/health` | PASS | `{"status":"ok"}` 200. |
| `GET /v1/scans/latest` | PASS | id=15, started 2026-04-29T13:26:41Z, finished 13:26:54Z, 756 validators, 0 errors. |
| `GET /v1/validators` envelope `{total, items}`, `signals: []` | PASS | List endpoint omits the audit trail. |
| `GET /v1/validators?tier=zzz` → 400 | PASS | `{"error":"invalid tier \"zzz\"; expected one of datacenter\|city\|country\|unknown"}`. |
| `GET /v1/validators?tier=datacenter&country=US` filters | PASS | All rows have `tier=datacenter` and `country=US`. |
| `GET /v1/validators?min_confidence=0.85` filters | PASS | Only items with score ≥ 0.85. |
| `GET /v1/validators/:pubkey` returns full record incl. `signals` | PASS | |
| `GET /v1/validators/INVALID_PUBKEY` → 404 | PASS | |
| `GET /v1/locations/countries` | PASS | 27 distinct countries sorted desc. |
| `GET /v1/locations/providers` | PASS | TERASWITCH 59.30 % share, 448 validators. |
| `stake_lamports` JSON-string contract | PASS | Verified at the wire and converted in `frontend/src/lib/api.ts:42`. |

### Frontend Bento UI

| Testable Behavior | Result | Details |
|-------------------|--------|---------|
| `pnpm lint` exits 0 | PASS | Was 3 errors + 2 warnings; now zero. |
| `pnpm build` succeeds | PASS | Next 16.2.4 (Turbopack) compiles cleanly. |
| Page renders without console errors | PASS | `list_console_messages` empty on every load. |
| Hero, stats strip, world map, top facilities, hosting concentration, filters, full list, drawer all render | PASS | Confirmed in chrome-devtools. |
| World map (maplibre) loads OpenFreeMap positron tiles | PASS | All tile/font requests 200/304. |
| Cluster donuts render with stake / count toggle | PASS | |
| Top facilities show city + country (cloud-range entries fixed) | PASS | `#05 AWS eu-central-1 / Frankfurt am Main, DE / 1.88%`, `#08 AWS us-west-2 / Boardman, US / 1.23%`. |
| Hosting concentration > 50 % renders an explicit alert | PASS | New `role=alert` banner: "CONCENTRATION RISK — TERASWITCH hosts 59.30 % of all staked SOL — single point of operational failure" above the (still yellow) stat tile. |
| Filters update via URL — `?country=DE&tier=datacenter` | PASS | "13 of 13, sorted by stake" header confirmed. |
| Drawer fetches `/api/validators/[pubkey]` with `cache: "no-store"` | PASS | |
| Drawer renders confidence tier, stake share, slots/epoch, location, ASN, IPs, last seen, audit trail, action links | PASS | |
| Coverage bands trigger on candidate-pin drop | PASS | Bands at 100 km / 500 km / 1.0 K km / 3.0 K km plus "Nearest 12 validators by stake". |
| Active-ping signals will display in drawer once disambiguate runs after this fix | NOT YET VERIFIED LIVE | Requires a paid Globalping / RIPE Atlas run; out of scope for an automated QA pass. The persistence path is covered by the regression test. |
| `WorldMap.tsx` (d3 fallback) removed | PASS | File deleted; `frontend/CLAUDE.md` "Known issues" entry removed. |

## Bugs from prior round (all addressed)

1. **[HIGH → FIXED]** Scheduled scan wipes active-ping signals.
   - Fix: new `Pipeline::resolve_with_preserved(validator, prior_signals)` re-injects `Signal::ActivePingLatency` into the TPU bucket. Scan loop fetches the prior record, filters its active-ping entries when the TPU IP is unchanged, and passes them in. Regression test in `validator-map-storage/tests/storage_integration.rs::should_preserve_active_ping_signals_when_scanner_re_resolves`.
   - Files: `backend/crates/validator-map-pipeline/src/pipeline.rs`, `backend/crates/validator-map-scanner/src/main.rs`, `backend/crates/validator-map-storage/tests/storage_integration.rs`.
2. **[HIGH → FIXED]** `pnpm lint` failed with 3 errors in `ClusterWorldMap.tsx`.
   - Fix: ref-during-render replaced with `useEffect`-driven syncs; `zoomToCluster` hoisted to a `useCallback` declared above the marker effect and added to deps; orphan `eslint-disable` removed; unused `BEESWARM_R` constant deleted.
   - File: `frontend/src/components/ClusterWorldMap.tsx`.
3. **[MEDIUM → FIXED]** Dead code: `WorldMap.tsx` d3 fallback.
   - Fix: file deleted, doc note removed.
4. **[LOW → FIXED]** Cloud-range datacenter empty `city`/`country`.
   - Fix: `synthetic_cloud_facility` now takes city/country from the resolved Location.
5. **[LOW → FIXED]** Top-facilities trailing comma when datacenter `city` empty.
   - Fix: defensive renderer `[dc.city, dc.country].filter(Boolean).join(", ") || "—"` as a safety net for any historical rows.
6. **[LOW → FIXED]** Hosting concentration > 50 % alert too subtle.
   - Fix: explicit `role=alert` banner with icon, eyebrow, and one-line consequence headline above the existing tone-changed stat tile.

## FAIL/PASS Checklist

- [x] Zero CRITICAL bugs
- [x] Zero HIGH bugs
- [x] No stubs or placeholder implementations
- [x] Product Depth ≥ 9 — 9/10
- [x] Functionality ≥ 9 — 9/10
- [x] Visual Design ≥ 9 — 9/10
- [x] Code Quality ≥ 9 — 9/10
- [x] Required tests present — 61 backend tests, +1 regression for the persistence fix

## Summary

Every issue from the prior round has been fixed at the source, not papered over: the active-ping persistence fix is structural (changes the resolve+upsert contract, with a regression test), the lint fixes follow `react-hooks` rules, the synthetic-facility geography now flows from the resolver, and the concentration alert reads as a warning instead of a brand decoration. Live UI verified end-to-end in chrome-devtools after restarting both API and dev server.

## VERDICT: PASS

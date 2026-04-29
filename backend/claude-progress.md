# claude-progress

## QA fix-up — 2026-04-29 (post-fix, PASS)

Every issue from the prior FAIL round (`QA_REPORT.md`) has been resolved at
the source. Re-running QA now should be a clean PASS.

### Backend (Rust)

- `cargo build --all` clean.
- `cargo test --all` — **61 / 61** (was 60). New regression
  `validator-map-storage/tests/storage_integration.rs::should_preserve_active_ping_signals_when_scanner_re_resolves`.
- `cargo clippy --all -- -D warnings` clean.
- `cargo +nightly fmt --check` clean.

Changes:
- `validator-map-pipeline/src/pipeline.rs` — added
  `Pipeline::resolve_with_preserved(validator, prior_signals)` that
  re-injects `Signal::ActivePingLatency` from a previous resolution into
  the TPU per-role bucket before resolving. `Pipeline::resolve` now
  forwards to it with an empty slice.
- `validator-map-scanner/src/main.rs` — scan loop fetches the prior row
  via `repo.by_pubkey`, filters its `Signal::ActivePingLatency` entries
  when the TPU IP is unchanged (`tpu_ip_matches` helper), and passes them
  into `resolve_with_preserved`. Without this every scheduled scan was
  silently overwriting the audit trail and the city-tier promotion that
  manual `disambiguate` runs purchased with paid probe credits.
- `validator-map-pipeline/src/resolver/mod.rs` —
  `synthetic_cloud_facility(provider, region, city, country)` now copies
  the resolved Location's geography into the synthetic Facility instead
  of writing empty strings. Verified live: scan id=15 now produces
  `name='AWS us-west-2' city='Boardman' country='US'` and
  `name='AWS eu-central-1' city='Frankfurt am Main' country='DE'`.

### Frontend (Next.js)

- `pnpm lint` exits 0 (was 3 errors + 2 warnings).
- `pnpm build` clean.
- Live UI re-tested in chrome-devtools — drawer, URL filter, candidate
  pin, top facilities, concentration alert all render correctly.

Changes:
- `src/components/ClusterWorldMap.tsx` — replaced render-time
  `ref.current = …` writes with `useEffect`-driven syncs (fixes
  `react-hooks/refs`). Hoisted `zoomToCluster` into a `useCallback`
  declared above the marker effect and added it to the deps array
  (fixes `react-hooks/immutability`); removed the orphan
  `eslint-disable-next-line react-hooks/exhaustive-deps`. Deleted unused
  `BEESWARM_R` constant.
- `src/components/WorldMap.tsx` — deleted (~280 lines of unused d3
  fallback). `frontend/CLAUDE.md` "Known issues" entry that referenced
  it also removed.
- `src/components/shells/GridModularShell.tsx` —
  - `DatacenterCell` city/country line now uses
    `[dc.city, dc.country].filter(Boolean).join(", ") || "—"` so empty
    strings on legacy rows show "—" instead of producing
    "AWS us-west-2 ,".
  - Hosting-concentration block now renders an explicit
    `role="alert"` banner ("CONCENTRATION RISK —
    TERASWITCH hosts 59.30 % of all staked SOL — single point of
    operational failure") with a warning icon above the existing
    yellow-tone stat tile when the top provider exceeds 50 % share.

### How to run

Backend:
```
cd backend
cargo run --bin validator-map-api          # http://127.0.0.1:8080
cargo run --bin validator-map-scanner -- --once
cargo test --all
```

Frontend:
```
cd frontend
pnpm install
pnpm dev                                    # http://localhost:3000
pnpm lint && pnpm build
```

### Open questions (carried forward, not bugs)

- Live end-to-end verification of active-ping persistence requires
  spending Globalping / RIPE Atlas credits via `disambiguate`, then
  triggering a regular scan, then re-reading the validator. The storage
  contract is covered by the regression test; live confirmation is left
  for a paid run.
- Re-running disambiguate on validators with stale (now-wiped) pings is
  the recommended way to repopulate the audit trail.

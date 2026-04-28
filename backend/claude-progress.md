# validator-map backend — progress log

## QA Round 1 — 2026-04-28

**VERDICT: FAIL** (Code Quality 8/10, threshold is 9)

### Scores
- Product Depth: 9/10
- Functionality: 9/10
- Visual Design: N/A (backend-only scope)
- Code Quality: 8/10

### What works
- 5-crate workspace, both binaries (`validator-map-scanner`, `validator-map-api`) build clean
- All API endpoints functional (`/v1/health`, `/v1/validators`, `/v1/validators/:pubkey`, `/v1/scans/latest`, `/v1/locations/countries`)
- Pagination, filters (`limit`, `offset`, `min_confidence`, `country`, `city`, `tier`) all behave as specified
- Sort by `stake_lamports DESC` strictly monotonic across all 756 returned rows
- Scanner: `--once`, `refresh-cache` subcommand (AWS=3766, GCP=910, DigitalOcean=1217, Cloudflare=22 ranges fetched), graceful handling of corrupt JSON cache files, missing GeoLite2 mmdb, iptoasn download failure
- Pipeline: source filters non-staked nodes (5033 → 756), all 6 enrichers wired, `delete_stale_since` cleanup leaves zero orphaned rows
- Storage: schema and 4 indexes match spec; 2 migrations applied
- 19 tests, all passing, all in pipeline crate, all following AVNU `should_<action>_when_<condition>` Given/When/Then style
- Edge cases handled: SQL injection, path traversal, wrong HTTP method (405), unknown route (404), unknown pubkey (404), empty query params, malformed numeric params (400)

### What needs fixing (ordered)
1. **MEDIUM** `?tier=invalid` silently ignored (returns 756 rows instead of 400) — `api/src/main.rs:101`
2. **MEDIUM** `stake_lamports > 2^53` loses precision in the JS-only consumer (Next.js server) — serialize as string
3. **LOW** Dead config `cloud_ranges.cache_ttl_seconds` — wire it or drop it
4. **LOW** Doc drift: `CLAUDE.md:173` says "12 tests", actual is 19
5. **LOW** 2 clippy warnings (`map_identity` in geoip.rs, `new_without_default` in rdns.rs)
6. **LOW** `cargo +nightly fmt --check` reports drift in `model.rs` and `rdns.rs`
7. **LOW** `expect("reqwest client")` panics-on-startup at `http.rs:13` — propagate as Result
8. **LOW** City-tier branch not directly asserted in `should_prefer_geoip_country_over_asn_country`
9. **LOW** Zero tests in `validator-map-{common,storage,scanner,api}` crates — at least cover storage repos

See `QA_REPORT.md` for the full breakdown, file:line locations, and reproduction steps.

---

## QA Round 1 — fixes applied — 2026-04-28

All 9 issues from Round 1 addressed. Live re-verified the two MEDIUMs against a running API.

### Fixes
1. **`?tier` validation** — `api/src/main.rs::list_validators` now returns `400` with `{"error":"invalid tier \"zzz\"; expected one of datacenter|city|country|unknown"}` for unknown tier values. Empty tier still ignored. `ApiError::BadRequest(String)` variant added; `IntoResponse` impl emits the message.
2. **`stake_lamports` as JSON string** — added `validator_map_common::serde_helpers::u64_as_string` (custom serializer using `collect_str` + a `Visitor` accepting both string and integer for backward-compat). Applied to `Validator::stake_lamports` and `StoredValidator::stake_lamports`. Frontend `lib/api.ts` normalizes the string back to `number` at the boundary, so all downstream code keeps using `number` (precision drift is invisible at the SOL-formatting resolution).
3. **`expect("reqwest client")` → `Result`** — `pipeline::http::build_client` returns `Result<Client>`. Propagated through `SolanaRpcSource::new`, `RdapEnricher::new`, `PeeringdbEnricher::new`, `Enrichers::load`, `Pipeline::load`, the `iptoasn` downloader, and `cloud_ranges::refresh_cache` — all already returned `Result`.
4. **clippy** — removed identity `.map(|(lat,lon)|(lat,lon))` in `geoip.rs`; added `impl Default for RdnsEnricher`. `cargo clippy --all` is clean.
5. **fmt** — `cargo +nightly fmt` applied; `--check` passes.
6. **Dead `cloud_ranges.cache_ttl_seconds`** — removed `CloudRangesConfig` from `pipeline::config` and from `profiles/mainnet.json`. The cloud-ranges enricher reads JSONs unconditionally (refresh is manual via `refresh-cache`), matching the same "no decorative knobs" decision that motivated removing `ScoringConfig`.
7. **Doc drift** — `backend/CLAUDE.md` updated: test count, JSON-string note on `stake_lamports`, explicit 400 on invalid `?tier`, list-endpoint omits `signals` callout.
8. **City-tier assertion** — `should_prefer_geoip_country_over_asn_country` now also asserts `tier == ConfidenceTier::City`. New test `should_resolve_datacenter_when_single_facility_no_hostname_hint` covers the previously untested single-facility-no-rDNS path.
9. **Storage integration tests** — new `crates/validator-map-storage/tests/storage_integration.rs` with 7 tests against a temp SQLite (covers `upsert`/`list`/`count`/`countries`/`delete_stale_since` (timeline + zero-stake), `ScanRunRepo::start+finish+latest`, and a regression test asserting `stake_lamports` JSON shape).

### Verification
- `cargo build --all` ✅
- `cargo clippy --all` ✅ 0 warnings
- `cargo +nightly fmt --check` ✅ 0 diff
- `cargo test --all` ✅ **27 tests pass** (20 pipeline + 7 storage), 0 fail
- Live API:
  - `GET /v1/validators?tier=zzz` → `400 {"error":"invalid tier \"zzz\"…"}` ✅
  - `GET /v1/validators?tier=` (empty) → 200, full result ✅
  - `GET /v1/validators?tier=datacenter` → 200, only datacenter rows ✅
  - `GET /v1/validators` returns `"stake_lamports":"15237403753639879"` (JSON string) ✅
  - `GET /v1/validators/:pubkey` also stringifies ✅
- Frontend `pnpm build` ✅ — `lib/api.ts::normalizeValidator` converts string → number at the boundary so existing components are unchanged.

### Files changed
- `backend/CLAUDE.md` — test count, validator notes, API doc
- `backend/profiles/mainnet.json` — drop `cloud_ranges` block
- `backend/.gitignore` (via root) — ignore `data/`, `*.sqlite`, `GeoLite2-*/`
- `backend/crates/validator-map-common/src/lib.rs` — pub mod serde_helpers
- `backend/crates/validator-map-common/src/serde_helpers.rs` — new (u64_as_string)
- `backend/crates/validator-map-common/src/model.rs` — apply u64_as_string on Validator::stake_lamports
- `backend/crates/validator-map-pipeline/src/http.rs` — return Result, drop expect()
- `backend/crates/validator-map-pipeline/src/config.rs` — drop CloudRangesConfig
- `backend/crates/validator-map-pipeline/src/source/solana_rpc.rs` — Result<Self>
- `backend/crates/validator-map-pipeline/src/enrichment/{rdap,peeringdb,iptoasn,cloud_ranges,mod}.rs` — propagate Result, fmt, clippy fixes
- `backend/crates/validator-map-pipeline/src/enrichment/geoip.rs` — drop identity map
- `backend/crates/validator-map-pipeline/src/enrichment/rdns.rs` — add Default impl
- `backend/crates/validator-map-pipeline/src/pipeline.rs` — `?` after `SolanaRpcSource::new`
- `backend/crates/validator-map-pipeline/src/resolver/mod.rs` — City-tier assertion + new test
- `backend/crates/validator-map-storage/Cargo.toml` — dev-deps tempfile
- `backend/crates/validator-map-storage/src/validators.rs` — apply u64_as_string on StoredValidator::stake_lamports
- `backend/crates/validator-map-storage/tests/storage_integration.rs` — new (7 integration tests)
- `backend/crates/validator-map-api/src/main.rs` — tier validation, BadRequest variant
- `frontend/src/lib/api.ts` — normalizeValidator at the boundary

### How to run
```bash
# Backend
cd backend
cargo run --bin validator-map-scanner -- refresh-cache    # populate cache/cloud-ranges/
cargo run --bin validator-map-scanner -- --once           # single scan
cargo run --bin validator-map-api                         # serve on 127.0.0.1:8080

# Tests
cargo test --all                                          # 27 tests
cargo clippy --all && cargo +nightly fmt --check          # both clean
```

### Status
All Round 1 issues closed. Ready for Round 2 QA.

---

## Phase 2 — RIPE Atlas active measurement — 2026-04-28

Phase 2 of the pipeline (active disambiguation) is now implemented and live-tested against the real RIPE Atlas REST API.

### Architecture
- **`pipeline::measurement::ripe_atlas`** — REST client (`RipeAtlasClient`) with `from_config()` (returns `Ok(None)` when no API key — clean disable path), `create_one_off_ping(target, probe_ids)`, `wait_for_results(msm_id)`, `stop(msm_id)`. Authenticated via `Authorization: Key <api_key>` header.
- **`CURATED_PROBES`** — hand-picked anchor list (18 probes covering Frankfurt, Amsterdam, London, Paris, Stockholm, Madrid, Vilnius, Ashburn, NY, Chicago, Dallas, LA, Toronto, Tokyo, Singapore, Hong Kong, Sydney, São Paulo). Bundled to avoid a probe-registry round-trip every run. `select_probes(n)` returns the first `n`.
- **`Signal::RipeAtlasLatency`** — new variant carrying `probe_id`, `probe_city/country/lat/lon`, `rtt_ms`. Persisted in `signals_json` like every other signal, viewable on `/v1/validators/:pubkey`.
- **Resolver** — when `tier != Datacenter`, looks at the closest RIPE probe; if `rtt < 3 ms` and no city is set, promotes to `City` tier with the probe's city/country/coords (score 0.65). If `rtt < 10 ms` and no country is set, sets the country (Country tier, score 0.4). Won't overwrite a city already set by GeoIP/PeeringDB.
- **Scanner subcommand** `ripe-disambiguate [--limit N] [--tier country|unknown]` — picks top-N (by stake) validators at the requested tier from the DB, schedules `probes_per_validator` × N pings, waits for results, builds signals, re-resolves, upserts. Credit-budget capped (`ripe_atlas.max_credits_per_run`, ping=10 credits/result). Env-overridable API key via `APP_RIPE_ATLAS_API_KEY`.

### Config additions (`profiles/mainnet.json`)
```json
"ripe_atlas": {
  "base_url": "https://atlas.ripe.net/api/v2",
  "api_key": null,
  "max_credits_per_run": 5000,
  "probes_per_validator": 5,
  "measurement_timeout_seconds": 120
}
```

### New tests (5)
- `should_promote_to_city_when_ripe_probe_under_3ms` — sub-3ms wins, sets city + coords
- `should_keep_country_tier_when_all_ripe_rtts_above_3ms` — 5ms doesn't promote
- `should_not_overwrite_city_with_ripe_when_geoip_already_known` — GeoIP wins
- `select_probes::should_return_n_probes_when_n_within_curated_size`
- `select_probes::should_clamp_to_curated_size_when_n_too_large`
- 2 `results_to_signals` cases (drop missing RTTs, skip unknown probe IDs)

Total: **34 tests** (25 pipeline + 7 storage + 2 RIPE-helper), 0 fail.

### Live verification
```
$ APP_RIPE_ATLAS_API_KEY=fake ./target/debug/validator-map-scanner ripe-disambiguate --limit 1
INFO ripe-disambiguate starting candidates=1 probes=5 credits_per_validator=50 budget=5000
WARN ripe schedule failed pubkey=Fd7btgy… error=measurement error create measurement 401 Unauthorized: {"error":{"detail":"The provided API key does not exist","status":401,…}}
INFO ripe-disambiguate complete credits_used=0 promoted_to_city=0 still_country=0 errors=1
```
End-to-end network path verified — real RIPE Atlas API hit, structured error returned, scanner logs cleanly and exits zero.

Edge cases verified:
- `--tier garbage` → clean error via `ConfidenceTier::from_str`
- `--tier unknown` (no candidates in DB) → "candidates=0", no API calls
- `--limit 0` → "nothing to do" + early exit
- Budget too small for one validator → warn + early exit
- No API key (profile + env empty) → "API key not configured" + exit 0

### Setup steps for the user
1. `https://atlas.ripe.net/sso/login` — create account
2. `https://atlas.ripe.net/keys/` — create API key with **"Schedule a new measurement"** + **"Stop a measurement"** permissions
3. Either: paste into `backend/profiles/mainnet.json::ripe_atlas.api_key`, or export `APP_RIPE_ATLAS_API_KEY=<key>` (preferred — keeps the key out of git)
4. Run: `cargo run --bin validator-map-scanner -- ripe-disambiguate --limit 50 --tier country`

### Status
Phase 2 wired and tested up to the real RIPE 401. Awaiting a real API key for an end-to-end measurement run that actually returns RTTs and re-tiers validators.

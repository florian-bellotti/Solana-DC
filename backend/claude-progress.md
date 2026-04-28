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

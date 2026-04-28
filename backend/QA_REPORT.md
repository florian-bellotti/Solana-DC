# QA Report — validator-map (backend only)
## Date: 2026-04-28
## Round: 1

Scope: backend Rust workspace under `backend/` (5 crates, 2 binaries). Frontend not evaluated per user instructions.

## Scores

| Criterion | Score | Notes |
|-----------|-------|-------|
| Product Depth | 9/10 | All Phase 1 stages (rDNS, cloud-ranges, iptoasn, GeoLite2, RDAP, PeeringDB) wired and producing signals. One dead config field (`cloud_ranges.cache_ttl_seconds`) violates the project's "no decorative knobs" rule. |
| Functionality | 9/10 | All API endpoints + filters work, scanner CLI runs, refresh-cache fetches 4 providers, edge cases covered (empty params, SQL injection, unknown route/method/pubkey). One JSON-precision concern for stakes > 2^53 lamports affects JS clients silently. `?tier=invalid` is silently ignored where `?min_confidence=invalid` returns 400. |
| Visual Design | N/A | Backend-only, no UI surface. |
| Code Quality | 8/10 | Module structure clean, AVNU style respected, tests follow Given/When/Then. 2 clippy warnings, 1 nightly-fmt drift, doc drift (CLAUDE.md says "12 tests", actual is 19), `expect()` in startup path, zero tests in `validator-map-{common,storage,scanner,api}`. |

## Feature-by-Feature Testing

### Feature: API endpoints (axum, port 8080, private)

| Testable Behavior | Result | Details |
|-------------------|--------|---------|
| `GET /v1/health` returns 200 with `{"status":"ok"}` | PASS | Verified live. |
| `GET /v1/validators` returns sorted-by-stake list | PASS | 756 rows returned, `monotonic_desc=True` over the full set, head stakes 15.24M / 14.17M / 12.79M SOL match DB top-3. |
| `GET /v1/validators` honors `?limit` | PASS | `limit=2` returns 2 items. |
| `GET /v1/validators` honors `?offset` | PASS | `offset=0` → `Fd7btgy…`, `offset=1` → `HEL1USMZ…` (different pubkeys). |
| `GET /v1/validators` honors `?tier` | PASS | `tier=datacenter` returns 47 items, all tier=datacenter (matches DB count). |
| `GET /v1/validators` honors `?country` | PASS | `country=ZZ` (nonexistent) → empty result. |
| `GET /v1/validators` honors `?city` | PASS | `city=Tokyo` → 46 items, all `city=Tokyo, country=JP`. |
| `GET /v1/validators` honors `?min_confidence` | PASS | `min_confidence=0.8` → 47 items, only `tier=datacenter`. |
| `GET /v1/validators` clamps `?limit` | PASS | `?limit=99999` returns full set (756 < 20k cap). |
| `GET /v1/validators` rejects malformed numeric params | PASS | `min_confidence=foo` → 400 with deserialize error. |
| `GET /v1/validators` rejects malformed `?tier` | FAIL | `tier=zzz` is silently ignored (returns full 756). Inconsistent with `?min_confidence` validation. See `api/src/main.rs:101` — `from_str(s).ok()` swallows the error. |
| `GET /v1/validators` accepts empty filter values | PASS | `country=&tier=` returns all (filter applies `|s| !s.is_empty()`). |
| `GET /v1/validators` excludes `signals` from list response | PASS | `signals=[]` for list rows; saves bandwidth. |
| `GET /v1/validators/:pubkey` returns full record | PASS | Top OVH validator returns 68 signals (PeeringDB facility list). |
| `GET /v1/validators/:pubkey` 404 for unknown | PASS | `GET /v1/validators/abc123` → 404 `{"error":"not found"}`. |
| `GET /v1/validators/:pubkey` rejects path traversal | PASS | `GET /v1/validators/../../etc/passwd` → 404 (axum normalizes). |
| `GET /v1/scans/latest` returns last scan run | PASS | Returns scan_id 9, status=success, validators_count=756. |
| `GET /v1/scans/latest` 404 when no scan | PASS | Verified in earlier session before first scan. |
| `GET /v1/locations/countries` returns counts | PASS | `[{"country":"DE","count":147},…]` sorted desc. |
| 405 on wrong HTTP method | PASS | `POST /v1/validators` → 405. |
| 404 on unknown route | PASS | `GET /v1/foobar` → 404. |
| Bound parameters prevent SQL injection | PASS | `country=US' OR 1=1--` → 0 results, no error. |
| Bind to 127.0.0.1 only (private) | PASS | `profiles/mainnet.json::api.bind = "127.0.0.1:8080"`, code reads it verbatim. |

### Feature: Scanner CLI

| Testable Behavior | Result | Details |
|-------------------|--------|---------|
| `--help` lists subcommand | PASS | `refresh-cache` listed under Commands. |
| `--once` runs single scan and exits | PASS | Earlier session: 8s end-to-end, 756 validators, exit 0. |
| Scheduled mode (`scan_interval_seconds`) | PASS (by inspection) | `tokio::select!` with sleep + ctrl-c, verified by code reading; not run for 6h. |
| `refresh-cache` populates 4 providers | PASS | AWS=3766, GCP=910, DigitalOcean=1217, Cloudflare=22. JSON files in `cache/cloud-ranges/` validate against `ProviderSnapshot { provider, fetched_at, entries }`. |
| Invalid subcommand → error | PASS | `validator-map-scanner garbage` → "unrecognized subcommand 'garbage'", exit ≠ 0. |
| `--once` is ignored when subcommand provided | PASS (per spec) | `validator-map-scanner --once refresh-cache` runs `refresh-cache` only (matches spec text "Ignored when a subcommand is given"). |
| Resilient to corrupt JSON in cloud-ranges/ | PASS | Injected `{"this_is": "garbage"}` and replaced `aws.json` with non-JSON: scanner logged 2 parse warnings and continued. |
| Resilient to missing GeoLite2 mmdb | PASS | Earlier sessions: `WARN geoip disabled`, scanner continues. |
| Resilient to iptoasn download failure | PASS (by inspection) | `iptoasn.rs:43-50`: falls back to stale TSV when network call fails; hard error only when no cached copy exists. |

### Feature: Pipeline / enrichment

| Testable Behavior | Result | Details |
|-------------------|--------|---------|
| Source filters non-staked nodes | PASS | DB count went 5033 → 756 after `stake_lamports == 0` filter at source. |
| rDNS via hickory-resolver | PASS | Signals contain `Rdns { hostname }` for IPs that have PTR. |
| Cloud-range matching | PASS | Top 5 datacenter validators show explicit AWS regions (us-east-1, us-west-2, eu-central-1). |
| iptoasn enricher loads dataset | PASS | `iptoasn loaded count=521144` at startup. |
| iptoasn returns ASN+country | PASS | Top OVH validator: `Iptoasn(Asn { number=16276, org=OVH, country=FR })` in signals. |
| GeoIP MaxMind lookup | PASS | Tokyo/Frankfurt/Amsterdam/Singapore validators all show `GeoIpCity` with city, country, lat, lon. |
| RDAP cached on disk | PASS | `cache/rdap/<ip>.json` files written, second-run hits cache. |
| PeeringDB ASNs queried in parallel | PASS (by inspection) | `enrichment/mod.rs:90` uses `join_all` over distinct ASNs. |
| Resolver country precedence (GeoIP > ASN registrar) | PASS | Test `should_prefer_geoip_country_over_asn_country` covers; live data shows Tokyo→JP, Frankfurt→DE (not US). |
| Resolver applies country centroid as fallback | PASS | OVH validator with no city has `latitude=43.63, longitude=-79.37` (GeoIP, not centroid since GeoIP gave coords) and `country=CA` from iptoasn — centroid path tested via `should_fall_back_to_country_centroid_when_only_country_known`. |
| Resolver fallthrough fix (Unknown → City/Country) | PASS | Test `should_fall_back_to_country_when_hostname_hint_matches_no_facility` exercises it; live result: `unknown=0` (was 1 before the fix). |

### Feature: Storage (SQLite + sqlx)

| Testable Behavior | Result | Details |
|-------------------|--------|---------|
| Schema matches spec | PASS | All 13 columns on `validators`, all 7 columns on `scan_runs` exactly as documented. |
| Required indexes present | PASS | `idx_validators_stake (DESC)`, `idx_validators_tier`, `idx_validators_last_scanned_at`, `idx_scan_runs_started`. |
| Migrations applied at startup | PASS | `_sqlx_migrations` has rows for `1: initial` and `2: index last scanned at`. |
| `upsert` updates existing rows | PASS | Re-running scan updates `last_scanned_at` without duplicating. |
| `delete_stale_since` evicts unstaked + stale | PASS | Earlier scan reported `evicted=4277` (the non-staked nodes). DB query `SELECT COUNT(*) WHERE stake_lamports=0` returns 0 after every scan. |
| List query omits `signals_json` | PASS | List endpoint returns `signals: []`; single endpoint returns full audit trail. |
| `json_extract` filters work | PASS | `?country=` and `?city=` correctly filter via SQLite JSON1. |

### Feature: Tests

| Testable Behavior | Result | Details |
|-------------------|--------|---------|
| `cargo test --all` passes | PASS | 19 tests pass, 0 fail. |
| Tests follow AVNU style | PASS | All named `should_<action>_when_<condition>`, Given/When/Then comments, nested mod-per-function. |
| Spec claim of "12 tests" | FAIL | Doc drift: `CLAUDE.md:173` says `cargo test --all # 12 tests, all in pipeline`. Actual: 19 tests, all in pipeline crate. |
| Scoring branches covered | PARTIAL | 6 of 8 branches directly tested. Datacenter-via-single-facility-no-hostname not directly asserted; City tier not asserted in `should_prefer_geoip_country_over_asn_country` (city is set but `tier == City` not checked). |

### Feature: Build / lint / format

| Testable Behavior | Result | Details |
|-------------------|--------|---------|
| `cargo build --all` clean | PASS | No errors, no warnings. |
| `cargo clippy --all` clean | FAIL | 2 warnings: (1) `geoip.rs:43` `clippy::map_identity` — unnecessary identity `.map(|(lat,lon)| (lat,lon))`. (2) `rdns.rs:15` `clippy::new_without_default` — `RdnsEnricher::new()` has no `Default` impl. |
| `cargo +nightly fmt --check` clean | FAIL | Diff in `crates/validator-map-common/src/model.rs:40` (`Signal` enum formatting). |

## Bugs Found (sorted by severity)

1. **[MEDIUM]** `?tier=invalid` silently ignored on `GET /v1/validators` — returns full 756 rows instead of 400. Inconsistent with `?min_confidence=foo` which DOES return 400 (axum's deserializer rejects). Root cause: `api/src/main.rs:101` uses `params.tier.as_deref().and_then(|s| ConfidenceTier::from_str(s).ok())`, which converts an unknown tier to `None` (no filter). Fix: validate explicitly and return `400 Bad Request` when `tier` is present but not in {datacenter,city,country,unknown}.

2. **[MEDIUM]** `stake_lamports` exceeds JS safe integer (2^53 = 9_007_199_254_740_992) for the top validator (15_237_403_753_639_879). Spec says the API is "consumed exclusively by the Next.js server" → JSON.parse on Node will quantize the value to the nearest f64, drifting by up to ±2 lamports. For a single validator's display via `formatSol()` this is invisible (the M/k formatter only keeps 2 decimals), but any cross-validator total computed in JS will accumulate drift. Fix: serialize `stake_lamports` as a string (`#[serde(with = "serde_with::DisplayFromStr")]` or a custom adapter) — backend already pulls in `serde_with` (workspace dep). The frontend already does no arithmetic on the raw value beyond division so the change is small.

3. **[LOW]** Dead config field: `CloudRangesConfig::cache_ttl_seconds` in `pipeline/src/config.rs:51-53` and the corresponding `cloud_ranges.cache_ttl_seconds: 604800` in `profiles/mainnet.json` are never read anywhere. Same anti-pattern that motivated removing `ScoringConfig` (see `backend/CLAUDE.md` decisions log). Either delete the field or wire it into `refresh-cache`'s "skip if recent" logic.

4. **[LOW]** Doc drift: `backend/CLAUDE.md:173` says `cargo test --all # 12 tests, all in pipeline`. Actual is 19 tests. Other counts in the doc are accurate; just this one is stale.

5. **[LOW]** Clippy warning `map_identity` at `pipeline/src/enrichment/geoip.rs:43-44`. Fixable with `cargo clippy --fix --lib -p validator-map-pipeline`.

6. **[LOW]** Clippy warning `new_without_default` at `pipeline/src/enrichment/rdns.rs:15`. Either add `#[derive(Default)]` (cannot derive — has a non-Default field) or implement `Default` manually delegating to `new()`. The earlier conversation removed the manual `Default` impl during the cleanup pass; this needs re-adding (or suppressing the lint).

7. **[LOW]** `cargo +nightly fmt --check` fails on `pipeline/src/enrichment/rdns.rs` and `crates/validator-map-common/src/model.rs:40` (`Signal` enum). One `cargo +nightly fmt` would fix.

8. **[LOW]** `expect("reqwest client")` at `pipeline/src/http.rs:13` — panics during scanner/api startup if reqwest fails to build. Won't happen with current TLS flags, but is a sharp edge. Better to surface as `Result<Client>`.

9. **[LOW]** Scoring-branch test gap: `should_prefer_geoip_country_over_asn_country` populates `location.city` but does not assert `tier == ConfidenceTier::City`. The City-tier path is therefore not directly exercised by name. Add `assert_eq!(confidence.tier, ConfidenceTier::City)`.

10. **[LOW]** No tests in `validator-map-{common, storage, scanner, api}` crates. CLAUDE.md acknowledges "tests, all in pipeline" as the design, but storage's `upsert`, `list`, `delete_stale_since`, and `countries` paths plus the api's handlers are entirely uncovered. Consider at least an in-memory SQLite integration test for the storage repos.

## FAIL/PASS Checklist

- [x] Zero CRITICAL bugs
- [x] Zero HIGH bugs
- [x] No stubs or placeholders for in-milestone features
- [x] Product Depth ≥ 9? (9/10)
- [x] Functionality ≥ 9? (9/10)
- N/A Visual Design ≥ 9 (backend has no UI surface; scope per user)
- [ ] Code Quality ≥ 9? (8/10) — **fails**
- [x] Required tests present (per spec — pipeline-only is the design)

## Summary

The backend implements every Phase 1 feature listed in `backend/CLAUDE.md`: 5-crate workspace, scanner with `--once` and `refresh-cache`, axum API on `127.0.0.1:8080`, full pipeline (rDNS, cloud-ranges with 4 providers wired, iptoasn, GeoLite2, RDAP, PeeringDB), SQLite storage with migrations, stake-filtered source, stale-row eviction. Live data: 756 staked validators resolved at 47 datacenter / 500 city / 209 country / 0 unknown. Edge cases (empty filters, SQL injection, malformed numerics, unknown routes, corrupt cache files, missing mmdb) are handled gracefully.

Two MEDIUM bugs prevent a clean PASS: the API silently drops `?tier=invalid` queries, and `stake_lamports > 2^53` lamports lose precision when the documented JS-only consumer parses the JSON. Eight LOW issues span doc drift, clippy/fmt drift, dead config, an `expect()` in startup, and a scoring-branch test gap.

## VERDICT: FAIL

The strict rubric requires all four scored criteria ≥ 9. Code Quality scores 8 because of: 2 clippy warnings, nightly-fmt drift in two files, doc drift (test count), one dead config field, an `expect()` in the HTTP factory, and zero tests in 4 of 5 crates. Functionality and Product Depth land at 9; Visual Design is N/A (backend-only scope per user). The two MEDIUM bugs do not by themselves trigger automatic FAIL but each is real and worth fixing now while the contract surface is small.

## Required Fixes (ordered by priority)

1. **Validate `?tier`** in `api/src/main.rs:list_validators`. When `params.tier` is `Some(s)` but `ConfidenceTier::from_str(s)` errors, return `400 Bad Request` with a body like `{"error":"invalid tier"}`. Add an api-crate integration test (`should_return_400_when_tier_invalid`).

2. **Stringify `stake_lamports` in JSON.** Use `serde_with::DisplayFromStr` (already in workspace deps) on `Validator::stake_lamports` (or define a `u64_as_string` adapter). Update the frontend type to `stake_lamports: string` and convert at the formatter boundary. Add a unit test asserting the JSON shape `"15237403753639879"` (with quotes).

3. **Fix clippy warnings:**
   - `pipeline/src/enrichment/geoip.rs:43-44`: drop the trailing `.map(|(lat, lon)| (lat, lon))`.
   - `pipeline/src/enrichment/rdns.rs:15`: add an explicit `impl Default for RdnsEnricher` that calls `Self::new()`.

4. **Run `cargo +nightly fmt`** to clear the formatting drift in `model.rs` and `rdns.rs`.

5. **Decide on `cloud_ranges.cache_ttl_seconds`:** either delete it from `CloudRangesConfig` and `profiles/mainnet.json`, or wire it into the scanner so that `refresh-cache` is auto-invoked at scanner startup when the on-disk snapshots are older than the TTL. Document the decision in CLAUDE.md.

6. **Update `backend/CLAUDE.md:173`** from `cargo test --all # 12 tests, all in pipeline` to the actual count (19 today; preferably link to a `cargo test --all 2>&1 | grep "test result"` recipe so the doc doesn't drift again).

7. **Replace the `expect()` in `pipeline::http::build_client`** with proper error propagation (`Result<reqwest::Client, Error>`), and surface the error at construction sites.

8. **Add City-tier assertion** to `should_prefer_geoip_country_over_asn_country`: `assert_eq!(confidence.tier, ConfidenceTier::City);`.

9. **Add a minimal storage integration test** (using `sqlx::sqlite::SqlitePool` with `:memory:` or a temp file) covering at least: `ValidatorRepo::upsert` then `list` round-trip, `delete_stale_since`, `countries` aggregation. Even one test per repo closes the coverage gap that lets the storage crate sit at zero.

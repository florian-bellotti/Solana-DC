# validator-map — backend

Rust backend for `validator-map`. Two long-running concerns produced from one cargo workspace:

- **`validator-map-scanner`** (binary) — periodic job that resolves every Solana mainnet validator's network location and persists the result to SQLite. Also runs as a one-shot CLI via `--once`, exposes a `refresh-cache` subcommand to pull cloud IP-range snapshots, and a `disambiguate` subcommand for active ping measurement.
- **`validator-map-api`** (binary) — read-only HTTP API consumed by the Next.js server in `../frontend/`. Reachable on the public internet at `http://72.61.93.60:8090` so the Vercel-hosted frontend can call it; the only access control is a per-IP rate limiter, since every endpoint serves data that is already publicly derivable from the cluster.

The frontend never talks to this API directly from the browser — all calls are proxied through Next.js server components / route handlers, which is what keeps the wire shape (lamports as strings, etc.) hidden from clients. The API binary itself binds `127.0.0.1:8080` locally; the Docker image rewrites the bind to `0.0.0.0:8080` so docker-compose can map host port 8090 to it.

For Rust coding conventions (workspace structure, Cargo.toml rules, error handling, naming, testing, logging), see `docs/coding-style.md`. This file documents only what is project-specific. All `cargo` commands run from this `backend/` directory.

## Pipeline

### Passive enrichment (runs on every scan)

1. **Source** — Solana RPC `getClusterNodes` + `getVoteAccounts`, merged. Non-staked gossip participants (RPC-only, closed vote accounts) are dropped at this stage so they never burn enrichment budget.
2. **rDNS** — PTR per IP via `hickory-resolver`.
3. **Cloud IP ranges** — IP↔(provider, region) match against snapshots in `cache/cloud-ranges/`. Snapshots are populated by `validator-map-scanner refresh-cache` (AWS, GCP, DigitalOcean, Cloudflare). Azure / Hetzner / OVH have no clean public source.
4. **iptoasn** — bulk IP→(ASN, country, org) lookup via the public iptoasn.com dataset (~520k IPv4 ranges, in-memory binary search). Refreshed every 14 days at scanner startup.
5. **MaxMind GeoLite2** — fallback city + ASN for the 5–10 % the iptoasn dataset doesn't pin precisely. Requires user-supplied `.mmdb` files (see *GeoLite2 setup* below).
6. **RDAP** — registry lookup against `rdap.org`, with on-disk cache.
7. **PeeringDB** — ASN → list of facilities, in parallel for all ASNs surfaced in the previous stages. Disk-cached.

### Active measurement (on-demand)

`validator-map-scanner disambiguate --backend {ripe-atlas|globalping}` runs 1–3 narrowing ping passes per candidate validator:

- **Pass 1** picks `probes_per_pass` anchors. When the validator already carries a passive-enrichment `(lat, lon)` (city tier from GeoIP, country centroid, …) the selection is biased to anchors within `PRIOR_INITIAL_RADIUS_KM` (3 000 km, ~one continent) of that prior. Falls back to a globally-diverse greedy farthest-point spread when no prior is set or the radius is empty of anchors. Without the prior bias, validators in under-anchored regions (Africa, parts of South America) would burn pass 1 on the wrong hemisphere.
- **Pass 2 / 3** focus around the previous pass's closest probe. Search radius is derived from the best RTT (`rtt × 100 km/ms × narrow_safety_factor`, capped at 5 000 km — one continent span).
- **Stop** when RTT < `min_rtt_to_stop_ms` (default 0.5 ms — already inside the same DC), or improvement between passes < 5 %, or no anchors left in the radius, or budget exhausted.

The active-measurement IP is the **TPU IP** (with gossip / RPC as fallback). For HFT colocation decisions the TPU server is the actual ingress target — gossip can sit on cheap commodity hosting (AWS) while TPU sits in low-latency colo, which is the case for several top-stake validators.

Two backends with the same adaptive-narrow flow:

- **RIPE Atlas** (`--backend ripe-atlas`): probes selected by stable probe IDs from the anchor pool (~1 200 anchors, fetched live from `/api/v2/anchors/`, cached 7 days). Requires earned credits.
- **Globalping** (`--backend globalping`): probes selected by `(city, country)` location query from a curated metro pool. Free tier authenticated by API key (500 measurements/hr). No credits required at our usage volume.

Both produce `Signal::ActivePingLatency { source, ... }` so the resolver treats them identically. Resolver promotes Country / Unknown to City tier (score 0.65) when the closest probe across all passes sits within 3 ms; falls back to Country (0.4) within 10 ms. Won't overwrite a city already pinned by GeoIP / PeeringDB.

`select_for_narrowing` seeds from the **closest** anchor to the previous best (not the first registry entry) and excludes cities already pinged in earlier passes. New active-ping signals replace any prior ones on the validator — the drawer always shows the latest run only, not an accumulated history.

**`--verify-city` mode:** targets validators where `iptoasn.country` ≠ `geo_ip_city.country` (registrar mismatch — strong indicator MaxMind's city is wrong). Runs active ping on the TPU IP. Resolver overrides the GeoIP city when closest probe RTT < 3 ms and its city name differs (case- and accent-insensitive prefix match handles "Frankfurt am Main" / "São Paulo" forms). Confidence rises to 0.70 once the override fires — measurement-confirmed beats GeoIP-only.

**`--all` mode:** iterates over every validator (sorted by stake desc), skipping any that already carry an `ActivePingLatency` signal. Resumable: a killed run picks up exactly where it stopped on relaunch. `--all` lifts the `max_credits_per_run` / `max_probes_per_run` budget caps.

**Rate limiting:** Globalping sweeps self-pace from actual probe consumption (7.2 s of sleep per probe used = 500 probes/hr, the free-tier cap) and back off 15 min when the API answers 429 — without the backoff, one exhausted quota window turns every remaining candidate into an error. `--throttle-secs N` is only a floor on the inter-validator sleep; it is the sole governor for RIPE Atlas, which bills from a credit balance with no hourly window.

**`--loop-interval-secs N` mode:** instead of exiting after one sweep, sleep N seconds and sweep again, forever (transient failures are logged, never fatal). Combined with `--all` this keeps active-measurement coverage alive unattended: each iteration only re-measures validators whose signals eroded (TPU IP changed, node evicted and re-joined, new validator), so steady-state iterations are nearly free. This is how the `scanner-disambiguate` compose service runs in production.

The legacy `ripe-disambiguate` subcommand is kept as a deprecated alias for `disambiguate --backend ripe-atlas`.

### Per-IP enrichment + split deployment

Passive enrichment runs on **every distinct IP** (gossip / TPU / RPC) in parallel and tags each role-bearing signal (`Rdns`, `CloudRange`, `GeoIpCity`) with its source role. The resolver then resolves each role independently and picks the **TPU**-derived location as primary (gossip and RPC are fallbacks). When at least two roles resolve to different cities, `Location.split_deployment` records each role's city so the frontend can flag it.

This catches a class of validator that runs gossip on commodity cloud (e.g. AWS Ashburn) but TPU in a low-latency colo (e.g. NYC) — without split detection the validator was labelled with the gossip city, which is wrong for HFT readers.

### GeoIP "lat/lon without city name" promotion

MaxMind's GeoLite2 city DB sometimes returns precise lat/lon for an IP block but no city string (the block is mapped to a country/region centroid without a specific city in their gazetteer). The resolver reverse-geocodes such lat/lon to the nearest known metro within 75 km (`resolver::city_centroids`), promoting the validator from Country to City tier without needing an active ping pass.

### Active-ping preservation across passive scans

`Pipeline::resolve_with_preserved` accepts the previous record's signals and re-injects any `Signal::ActivePingLatency` into the TPU bucket before resolving. The scan loop fetches the previous record by pubkey, keeps the active-ping signals when the TPU IP is unchanged, and feeds them in. Without this, every regular scan would silently erase the active-ping audit trail collected by `disambiguate` runs and revert any city-tier promotion driven by a sub-3 ms ping result.

## Crate layout

```
backend/
├── Cargo.toml                     # workspace root
├── rustfmt.toml
├── Dockerfile                     # multi-stage Rust → debian-slim, both binaries
├── .dockerignore
├── .env                           # gitignored — APP_GLOBALPING_API_KEY
├── CLAUDE.md
├── docs/
│   └── coding-style.md
├── profiles/
│   └── mainnet.json               # RPC URL, scanner interval, cache TTLs
├── cache/                         # gitignored runtime data
│   ├── GeoLite2-City.mmdb         # user-supplied
│   ├── GeoLite2-ASN.mmdb          # user-supplied
│   ├── iptoasn/ip2asn-v4.tsv      # auto-refreshed
│   ├── cloud-ranges/{aws,gcp,...}.json  # populated by refresh-cache
│   ├── rdap/                      # per-IP RDAP responses
│   └── peeringdb/                 # per-ASN facility lists
├── data/
│   └── validator-map.sqlite       # auto-created on first run
├── .cargo/config.toml             # dev env vars
└── crates/
    ├── validator-map-common/      # types, errors, Display+FromStr for tier/status
    ├── validator-map-pipeline/    # source + http helper + enrichers + resolver
    ├── validator-map-storage/     # sqlx + SQLite, repos, migrations
    ├── validator-map-scanner/     # binary: scheduled scanner + refresh-cache + disambiguate
    └── validator-map-api/         # binary: HTTP API (axum)
```

Dependency graph:

```
common ← pipeline
common ← storage
common, pipeline, storage ← scanner
common, storage ← api
```

The pipeline crate is storage-agnostic — it produces `Resolution` values and lets the scanner persist them. A shared `pipeline::http` module owns the reqwest client construction + a `fetch_json` helper used by all HTTP-based enrichers (rdap, peeringdb, iptoasn) and the Solana RPC source.

## Domain model (lives in `validator-map-common`)

- `Validator { pubkey, stake_lamports, delinquent, gossip, tpu, rpc, version }` — `stake_lamports` is a `u64` in Rust but **serialised as a JSON string** (top mainnet validators carry ~1.5 × 10^16 lamports, exceeding JS's safe-integer range). The Next.js client converts back to `Number` at the API boundary.
- `Signal` — one piece of evidence: `Rdns`, `Rdap(Asn)`, `Iptoasn(Asn)`, `PeeringdbFacility(Facility)`, `CloudRange { provider, region, cidr, ip_role }`, `GeoIpCity { …, ip_role }`, `GeoIpAsn(Asn)`, `ActivePingLatency { source, probe_id, probe_city, probe_country, probe_latitude, probe_longitude, rtt_ms }`. The `ip_role` field on per-IP variants tags which of (gossip / TPU / RPC) the signal came from. The `source` field on `ActivePingLatency` is `"ripe_atlas"` or `"globalping"`. The variant is also accepted under its old `ripe_atlas_latency` name for backward compat. Always preserved end-to-end as the audit trail. `Signal::as_asn()` extracts the ASN from any ASN-bearing variant.
- `IpRole` (`gossip | tpu | rpc`) — tags signals by the IP they came from.
- `Asn`, `Facility`
- `ConfidenceTier` (`datacenter | city | country | unknown`) — implements `Display` + `FromStr` for SQLite binding and parsing.
- `Confidence { score: f32 (0..=1), tier }`
- `Location { datacenter, city, country, asn, latitude, longitude, split_deployment? }` — `split_deployment` is set when gossip / TPU / RPC resolve to materially different cities. Primary `city` / `datacenter` reflect the **TPU** location in that case (HFT-relevant).
- `SplitDeployment { gossip_city, gossip_country, tpu_city, tpu_country, rpc_city, rpc_country }` — per-role city snapshot.
- `Resolution { validator, location, confidence, signals, resolved_at }`
- `ScanRun`, `ScanStatus` — also `Display + FromStr`.

## Storage (SQLite via sqlx)

Two tables, no history (latest resolution overwrites). Migrations in `crates/validator-map-storage/migrations/`.

```sql
validators(
    pubkey TEXT PK, stake_lamports INT, delinquent INT,
    gossip_ip TEXT, tpu_ip TEXT, rpc_ip TEXT, version TEXT,
    location_json TEXT, confidence_score REAL, confidence_tier TEXT,
    signals_json TEXT, last_scanned_at TEXT, last_seen_at TEXT
);

scan_runs(
    id INT PK AUTOINCREMENT, started_at TEXT, finished_at TEXT,
    status TEXT, validators_count INT, error_count INT, error_message TEXT
);
```

Indexes: `stake_lamports DESC`, `confidence_tier`, `last_scanned_at`.

After each scan, `delete_stale_since(scan_started_at)` evicts validators that weren't touched in the current scan (covers nodes that left the cluster) and any row whose stake dropped to 0. The `list` query intentionally selects `NULL AS signals_json` — the audit trail is heavy and only the single-validator endpoint needs it.

## API surface (private, consumed by Next.js server)

- `GET /v1/health`
- `GET /v1/validators` — sorted by stake desc. Query: `?limit` (default + max 20k), `?offset`, `?min_confidence`, `?tier=datacenter|city|country|unknown`, `?country=…`, `?city=…`. Unknown tier values return **400 Bad Request**; empty values are ignored. Filtering on country/city is done via SQLite's `json_extract` over `location_json`. The list response omits `signals` (the audit trail can be heavy); use `/v1/validators/:pubkey` to get them.
- `GET /v1/validators/:pubkey` — full record including `signals` audit trail.
- `GET /v1/scans/latest`
- `GET /v1/locations/providers` — hosting providers (ASN org) ranked by total stake. Returns `{items: [{provider, validators, stake_lamports}], total_stake_lamports}`. The frontend renders the top 6 with concentration bars and shows a banner when the largest exceeds 50 % share.

JSON. Local runs bind to `127.0.0.1:8080`; the Docker image rewrites the bind to `0.0.0.0:8080` at build time so docker-compose's host port mapping (`0.0.0.0:8090:8080`) can reach it from the public internet.

Per-IP rate limiting (in `crates/validator-map-api/src/rate_limit.rs`):

- Token-bucket limiter keyed on the connecting IP. Refill rate = `ApiConfig::rate_limit_per_second`, capacity = `rate_limit_burst`. Override at runtime via `APP_RATE_LIMIT_PER_SECOND` / `APP_RATE_LIMIT_BURST`.
- `/v1/health` is exempt so liveness probes can't be limited out.
- Idle buckets evicted at 5 min so memory stays bounded by the active-client set.
- `0.0` disables the limiter entirely (local-dev default). Returns 429 when a bucket is exhausted.

## Scanner CLI

```bash
# Run scheduled (default: every 6 h)
cargo run --bin validator-map-scanner

# Single scan (CLI mode)
cargo run --bin validator-map-scanner -- --once

# Refresh cloud IP-range snapshots (manual; not triggered by the scan loop)
cargo run --bin validator-map-scanner -- refresh-cache

# Active-ping disambiguation. Backends: ripe-atlas (default) | globalping.
APP_RIPE_ATLAS_API_KEY=$YOUR_KEY \
  cargo run --bin validator-map-scanner -- disambiguate --backend ripe-atlas --limit 50 --tier country

APP_GLOBALPING_API_KEY=$YOUR_KEY \
  cargo run --bin validator-map-scanner -- disambiguate --backend globalping --limit 50 --tier country

# Full-fleet, resumable run (self-paces to Globalping's 500 probes/hr).
APP_GLOBALPING_API_KEY=$YOUR_KEY \
  cargo run --bin validator-map-scanner -- disambiguate --backend globalping --all

# Same, but as a permanent service: re-sweep every 6 h, only touching
# validators whose active-ping signals eroded since the last iteration.
APP_GLOBALPING_API_KEY=$YOUR_KEY \
  cargo run --bin validator-map-scanner -- disambiguate --backend globalping --all --loop-interval-secs 21600

# Re-verify city-tier validators where iptoasn.country ≠ geo_ip_city.country.
cargo run --bin validator-map-scanner -- disambiguate --backend globalping --verify-city --limit 50

# Single-pubkey debug.
cargo run --bin validator-map-scanner -- disambiguate --backend globalping --pubkey <pubkey>
```

Scan loop: fetch staked validators → enrich each IP (rDNS, cloud-ranges, iptoasn, GeoIP, RDAP in parallel; PeeringDB in a second wave fed by the surfaced ASNs) → resolve, preserving prior `ActivePingLatency` signals when the TPU IP is unchanged → upsert. Failures during enrichment of a single validator are logged and counted; they don't abort the scan. Completion records a `scan_runs` row.

`disambiguate` is **not** triggered by the regular scan loop. For each candidate the scanner:

1. Loads the anchor / probe registry (RIPE Atlas: auto-fetched from `/api/v2/anchors/` if the cache is older than `anchors_cache_ttl_seconds`, default 7 days. Globalping: curated metro list).
2. Calls `adaptive_locate` (or `globalping_adaptive_locate`) for 1–3 ping passes.
3. Re-runs the resolver with the original signals + the new `ActivePingLatency` signals.
4. Upserts.

Credit / probe accounting:

- **RIPE Atlas:** ping = 6 credits per probe (3 packets × 2 cr). Worst case = `probes_per_pass × max_passes × 6` per validator (default 5 × 3 × 6 = 90). Most validators converge in 1–2 passes (30–60 credits). The budget (`ripe_atlas.max_credits_per_run`, default 10 000) caps the run regardless of `--limit`.
- **Globalping:** counts probes (one ping = one probe). Default budget `globalping.max_probes_per_run = 500`.
- **`--all`** lifts both budget caps; rate limiting falls to the Globalping self-pacing (or `--throttle-secs` for RIPE Atlas).

## External services (all free tiers)

| Service | Purpose | Auth | Notes |
|---|---|---|---|
| Solana RPC `mainnet-beta` | `getClusterNodes`, `getVoteAccounts` | none | public; consider fallback URLs |
| iptoasn.com | bulk IP → ASN, country, org | none | weekly TSV download (~7 MB gz), 14-day cache |
| MaxMind GeoLite2 | fallback city + ASN | account license key | hand-placed `.mmdb` (see below) |
| RDAP (rdap.org bootstrap) | registrar org, country | none | unmetered, polite — disk cache |
| PeeringDB API | ASN → facilities | optional bearer | rate-limited; aggressive disk cache |
| AWS / GCP / DigitalOcean / Cloudflare | cloud detection | none | static JSONs pulled by `refresh-cache` |
| RIPE Atlas | active ping (`--backend ripe-atlas`) | API key | `ripe_atlas.api_key` in profile or `APP_RIPE_ATLAS_API_KEY` env. Earned credits from hosting a probe (~150/day per probe). |
| Globalping | active ping (`--backend globalping`) | API key | `globalping.api_key` in profile or `APP_GLOBALPING_API_KEY` env (the Docker compose loads `backend/.env`). Free tier: 500 measurements/hr per authenticated user — no per-call cost. |

## GeoLite2 setup (one-time)

MaxMind requires a free account and a license key:

1. Sign up at <https://www.maxmind.com/en/geolite2/signup>, generate a license key.
2. Download from <https://www.maxmind.com/en/accounts/current/geoip/downloads>:
   - **GeoLite2 ASN** → "Download GZIP"
   - **GeoLite2 City** → "Download GZIP"
3. Extract and move the `.mmdb` files into `backend/cache/`:

   ```bash
   tar -xzf ~/Downloads/GeoLite2-City_*.tar.gz -C /tmp
   tar -xzf ~/Downloads/GeoLite2-ASN_*.tar.gz -C /tmp
   mv /tmp/GeoLite2-City_*/GeoLite2-City.mmdb backend/cache/
   mv /tmp/GeoLite2-ASN_*/GeoLite2-ASN.mmdb   backend/cache/
   ```

   For Docker deployments, drop the same files into the `vmap_cache` named volume — see `DEPLOY.md`.

Without these, GeoIP enrichment is silently skipped (warning at scanner startup) and most validators stay at country tier instead of city tier.

## Confidence scoring (rule-based)

Hard-coded in `pipeline::resolver`. No calibration dataset.

- **Datacenter (0.8–0.9)** — cloud-range hit, OR rDNS hostname hint + matching/single PeeringDB facility, OR single PeeringDB facility for the ASN.
- **City (0.55–0.70)** — GeoIP city resolved (0.55), or active-ping probe within ≤ 3 ms RTT (0.65 — slightly higher because the latency bound is harder to fake), or `--verify-city` override that contradicted MaxMind (0.70).
- **Country (0.3–0.45)** — only a country, either via ASN registrar (iptoasn / RDAP), via PeeringDB facilities that all share a country, or via an active-ping probe within ≤ 10 ms in a country we didn't have yet (0.4).
- **Unknown (0.05)** — no usable signal.

Country precedence: GeoIP > ASN registrar (Teraswitch is US-registered but hosts globally; trusting the IP-derived country gives correct results). When a single PeeringDB facility resolves the ASN, that facility's country wins over the IP-derived country (sub-leased blocks routinely geolocate wrong).

When only a country is known, the resolver fills `latitude` / `longitude` from a small ISO 3166 → centroid table so the frontend map can still position a marker.

The cases above are covered by unit tests in `pipeline::resolver::tests`.

## Build & dev commands

```bash
cargo build
cargo test --all
cargo +nightly fmt
cargo clippy --all
```

Tests live in:

- `validator-map-pipeline` — resolver scoring (incl. active-ping override / weighted centroid / split-deployment), hostname pattern detection, JSON-RPC parse helpers, adaptive-narrowing helpers.
- `validator-map-storage` — provider canonicalization unit tests + `tests/storage_integration.rs` round-trips (`upsert` / `list` / `count` / `delete_stale_since` / `scan_runs`, plus a regression test asserting `stake_lamports` serialises as a JSON string and that active-ping signals are preserved across passive scans).
- `validator-map-api` — handler integration tests against an in-memory SQLite (health, list filtering, single-validator lookup, provider stake sum, scan-latest 404) plus unit tests for the rate-limit token bucket.
- `validator-map-scanner` — counter wiring + active-ping preservation under the scanner's resolve-with-preserved code path.

## Design choices

- **5 crates, two binaries** — scanner and api have very different lifecycles and dep surfaces; storage is shared.
- **SQLite over Postgres** — single-writer (scanner) + multi-reader (api) fits perfectly. Switch only if we need concurrent writers.
- **axum over actix-web** — simpler integration with sqlx and tokio.
- **iptoasn before RDAP** — covers ~99 % of validators with one in-memory lookup vs. RDAP's per-IP HTTP round-trip + rate limit. RDAP stays as a backup signal.
- **Country centroids in resolver, not frontend** — the frontend map renders raw `(lat, lon)`; the resolver is responsible for providing them.
- **No `ScoringConfig`** — config knobs that aren't read are worse than no knobs. Hard-coded literals.
- **No history tables** — latest resolution overwrites. Re-add `validator_history` only if charting drift becomes a requirement.
- **Public read-only API** — bound to `0.0.0.0:8080` inside the Docker container, exposed via host port 8090 so the Vercel frontend can reach it. Per-IP rate limit is the only access control; the data exposed (validator pubkeys, gossip/TPU IPs, derived locations) is already publicly derivable from the cluster, so authentication would gate inference rather than confidentiality. CORS is intentionally absent because the frontend talks to the API server-side only.

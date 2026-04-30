# validator-map

Locate Solana mainnet validators at **datacenter granularity** so HFT teams can pick a co-location facility that minimises latency to the top-stake validators.

The project is split into two halves:

| Folder | Stack | Role |
|---|---|---|
| [`backend/`](backend/CLAUDE.md) | Rust workspace (5 crates, 2 binaries) — `axum`, `sqlx`, `tokio`, `reqwest`, `hickory-resolver`, `maxminddb` | Periodic scanner + private HTTP API. Resolves each validator to (datacenter / city / country / unknown) by combining rDNS, cloud IP-range matching, iptoasn, MaxMind GeoLite2, RDAP, PeeringDB, and on-demand active ping (RIPE Atlas / Globalping). |
| [`frontend/`](frontend/CLAUDE.md) | Next.js 16 (App Router), React 19, Tailwind v4, maplibre-gl | Bento UI — world map, hosting concentration analytics, decentralization view, validator drawer with audit trail. |

Backend writes JSON; frontend consumes it via a Next.js server-only boundary. The browser never touches the backend directly, so the API stays bound to localhost without auth.

For production / server deployment, jump straight to [`DEPLOY.md`](DEPLOY.md).

---

## Getting started

You need three things on your machine:

1. **Rust** (1.92 or newer — earlier versions don't ship the `edition2024` Cargo feature some transitive deps require). Install via <https://rustup.rs>.
2. **Node 22 + pnpm 10**. `npm install -g pnpm@10` after Node is installed.
3. **MaxMind GeoLite2 mmdb files** (free, account required — see below).

Optional: **Docker Desktop** if you want to run the full stack via `docker compose` instead of separate dev servers.

### 1. Clone and install

```bash
git clone <repo-url> validator-map
cd validator-map

# Backend
( cd backend && cargo build --all )

# Frontend
( cd frontend && pnpm install )
```

### 2. MaxMind GeoLite2 (mandatory)

Without these `.mmdb` files the scanner runs but ~90 % of validators stay at `country` tier instead of being placed in a city. They are not redistributable, so each user fetches their own copy.

1. Sign up for a free MaxMind account: <https://www.maxmind.com/en/geolite2/signup>
2. Generate a license key once your account is active: <https://www.maxmind.com/en/accounts/current/license-key>
3. Download the **GZIP** archives from the downloads page (<https://www.maxmind.com/en/accounts/current/geoip/downloads>):
   - `GeoLite2 City` → "Download GZIP"
   - `GeoLite2 ASN` → "Download GZIP"
4. Extract and move the two `.mmdb` files into `backend/cache/`:

   ```bash
   mkdir -p backend/cache
   tar -xzf ~/Downloads/GeoLite2-City_*.tar.gz -C /tmp
   tar -xzf ~/Downloads/GeoLite2-ASN_*.tar.gz  -C /tmp
   mv /tmp/GeoLite2-City_*/GeoLite2-City.mmdb backend/cache/
   mv /tmp/GeoLite2-ASN_*/GeoLite2-ASN.mmdb   backend/cache/
   ```

   (For Docker deployments, copy them into the `vmap_cache` named volume instead — see [`DEPLOY.md`](DEPLOY.md).)

MaxMind ships fresh databases twice a week. Re-download every few weeks to keep the GeoIP signals reasonably current; their automated mirror tool (`geoipupdate`) also works if you want to schedule it.

### 3. Bootstrap cloud IP-range snapshots

The scanner detects AWS / GCP / DigitalOcean / Cloudflare hosting only when local snapshots of their published IP ranges are present. Pull them once:

```bash
cd backend
cargo run --bin validator-map-scanner -- refresh-cache
```

Re-run this every few weeks; provider ranges drift slowly.

### 4. (Optional) Globalping API key

Required only if you intend to run the active-ping disambiguator. Free tier, signup at <https://globalping.io>. Save the key in `backend/.env` (gitignored):

```bash
echo "APP_GLOBALPING_API_KEY=<your-key>" > backend/.env
chmod 600 backend/.env
```

The same path applies to RIPE Atlas if you prefer that backend (`APP_RIPE_ATLAS_API_KEY`).

### 4b. (Required for public deployment) API bearer token

When the API binds to a publicly reachable interface (the docker-compose setup
maps host port 8090 → container 8080 on `0.0.0.0`), gate it with a token:

```bash
echo "APP_API_TOKEN=$(openssl rand -hex 32)" >> backend/.env
```

Set the same value as `BACKEND_API_TOKEN` on the frontend (Vercel project env
var, or `frontend/.env.local` for local dev). Local dev that talks to a
loopback-bound API can leave both unset.

### 5. Run the stack (local dev)

In two terminals from the repo root:

```bash
# Terminal 1 — backend: one-shot scan, then start the API
cd backend
cargo run --bin validator-map-scanner -- --once
cargo run --bin validator-map-api
```

```bash
# Terminal 2 — frontend
cd frontend
pnpm dev
```

Open <http://localhost:3000>. The frontend talks to the API at `http://127.0.0.1:8080`; override with `BACKEND_URL` in `frontend/.env.local` if you need a different target.

The first scan typically completes in under a minute and stores ~750 validators in `backend/data/validator-map.sqlite`.

### 6. (Optional) Active ping with Globalping

Promote `country`-tier validators to `city` (and contradict GeoIP errors) with adaptive ping passes:

```bash
cd backend

# Top-stake country-tier validators (~33 today)
cargo run --bin validator-map-scanner -- \
  disambiguate --backend globalping --tier country --limit 50

# Re-verify city-tier validators where iptoasn ≠ MaxMind country
cargo run --bin validator-map-scanner -- \
  disambiguate --backend globalping --verify-city --limit 50

# Full fleet, resumable, throttled to stay under 500 measurements/hr
cargo run --bin validator-map-scanner -- \
  disambiguate --backend globalping --all --throttle-secs 12
```

`--all` skips validators that already carry an `ActivePingLatency` signal, so killing the run and relaunching picks up exactly where it stopped.

---

## Run via Docker (recommended for servers)

```bash
# 1. Setup secrets + GeoLite2 (see DEPLOY.md for the docker cp recipe)
echo "APP_GLOBALPING_API_KEY=<your-key>" > backend/.env

# 2. Build and start everything
docker compose build
docker compose up -d

# 3. Trigger the resumable Globalping run
docker compose --profile disambiguate up -d scanner-disambiguate
docker compose logs -f scanner-disambiguate
```

The compose stack only ships the backend (`api` on host port `8090`, plus the `scanner` and the profile-gated `scanner-disambiguate{,-ripe}` jobs). The frontend is deployed separately on Vercel and reaches the host via `BACKEND_URL`. Full deployment guide and operations notes in [`DEPLOY.md`](DEPLOY.md).

---

## Repository layout

```
validator-map/
├── README.md             # this file
├── DEPLOY.md             # production / server deployment guide
├── docker-compose.yml    # backend stack (api, scanner, scanner-disambiguate{,-ripe} profile-gated)
├── CLAUDE.md             # cross-cutting conventions for AI assistants
├── backend/
│   ├── CLAUDE.md         # backend deep-dive
│   ├── Dockerfile
│   └── crates/           # 5 Rust crates
└── frontend/
    ├── CLAUDE.md         # frontend deep-dive
    ├── Dockerfile
    └── src/              # Next.js App Router
```

## Useful commands cheat sheet

```bash
# Backend
( cd backend && cargo test --all )                    # unit + integration tests
( cd backend && cargo +nightly fmt && cargo clippy --all )

# Frontend
( cd frontend && pnpm lint && pnpm build )

# Scanner CLI
cargo run --bin validator-map-scanner -- --help
cargo run --bin validator-map-scanner -- disambiguate --help

# Inspect SQLite directly
sqlite3 backend/data/validator-map.sqlite \
  "SELECT confidence_tier, COUNT(*) FROM validators GROUP BY confidence_tier"

# Quick API sanity check
curl http://127.0.0.1:8080/v1/health
curl 'http://127.0.0.1:8080/v1/validators?limit=5' | jq .
```

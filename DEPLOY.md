# validator-map — deployment

A `docker-compose` stack of backend services on the host. The frontend is
deployed separately on Vercel and reaches this host over the public internet
at `http://72.61.93.60:8090`. Survives session disconnects via Docker's
restart policies. Resumable: kill the disambiguate container at any time
and the next start picks up where it stopped.

## Services

| Service                  | What it does                                                       | Default                  |
|--------------------------|--------------------------------------------------------------------|--------------------------|
| `api`                    | Read-only HTTP API on `0.0.0.0:8090` (consumed by Vercel frontend) | always on                |
| `scanner`                | Phase-1 passive scan, every 6 h                                    | always on                |
| `scanner-disambiguate`   | Phase-2 Globalping `--all` ping run, **resumable**                 | only with profile        |

The frontend is hosted on Vercel; configure `BACKEND_URL=http://72.61.93.60:8090`
(and optionally `BACKEND_REVALIDATE_SECONDS=300`) in the Vercel project's
environment variables. The frontend only talks to the backend from server
components (`src/lib/api.ts` is `server-only`), so CORS is not involved and
the value never leaks to the browser.

State lives in two named volumes: `vmap_data` (SQLite DB) and `vmap_cache`
(RDAP / PeeringDB / iptoasn / cloud-ranges / GeoLite2 mmdb).

## One-time setup

### 1. Globalping API key

Already at `backend/.env` (gitignored). On the server, recreate it:

```bash
echo "APP_GLOBALPING_API_KEY=<your-key>" > backend/.env
chmod 600 backend/.env
```

### 2. GeoLite2 mmdb files

MaxMind requires a free account. Generate a license key at
<https://www.maxmind.com/en/accounts/current/license-key>, then on the server:

```bash
# Build the api image first so we have a vmap_cache volume to write into
docker compose build api
docker compose up -d api          # creates the volume

# Copy your downloaded .mmdb files in
docker cp GeoLite2-City.mmdb vmap-api:/app/cache/
docker cp GeoLite2-ASN.mmdb  vmap-api:/app/cache/
docker compose restart api scanner   # reload pipeline with mmdb available
```

Without these the scanner still works but most validators stay at country
tier instead of city tier.

### 3. Cloud IP-range snapshots

```bash
docker compose run --rm scanner refresh-cache
```

Pulls AWS / GCP / DigitalOcean / Cloudflare ranges into `vmap_cache`. Re-run
every few weeks — provider ranges drift slowly.

## Run it

```bash
# Build everything
docker compose build

# Start the always-on services (api + scheduled scanner)
docker compose up -d

# Verify (locally on the host, and from anywhere on the internet)
curl http://127.0.0.1:8090/v1/health
curl http://72.61.93.60:8090/v1/health
```

The Vercel-deployed frontend will hit `http://72.61.93.60:8090` directly —
make sure the host firewall allows inbound TCP on port 8090.

## Globalping disambiguate (Phase 2 — all 756 validators)

Resumable, so kill / restart freely. Adds the `scanner-disambiguate`
container to the running stack:

```bash
docker compose --profile disambiguate up -d scanner-disambiguate

# Watch live progress (one log line per validator)
docker compose logs -f scanner-disambiguate
```

Sample log line:

```
INFO progress=42/634 pubkey=H4sm... probes_used=210 promoted=18 errors=0 disambiguating
```

`634` here is the count of *unpinged* validators at the start of this run.
A previous run that processed 122 validators leaves `756 − 122 = 634`. Killing
the container and restarting picks up from validator #1 of the now-smaller
remaining pool.

The container exits cleanly (status 0) once every validator carries an
`ActivePingLatency` signal. `restart: on-failure:50` brings it back only on
crashes, not on normal completion.

### Throttling vs. rate limit

Globalping free tier = **500 measurements/hr** per authenticated key. The
compose entry sets `--throttle-secs 12` (one validator every ~12 s). With
~5 probes/validator average that's ~1 500 probes/hr; under the cap. Bump
the throttle if you start hitting 429s in the logs:

```bash
# In docker-compose.yml under scanner-disambiguate.command, change "12" to "20".
docker compose up -d scanner-disambiguate
```

Total wall-clock: 756 × 12 s ≈ **2.5 hours**.

## Inspect / maintain

```bash
docker compose logs -f scanner          # scheduled scan output
docker compose logs -f api              # API requests
docker compose ps                       # container states
docker compose exec api sqlite3 /app/data/validator-map.sqlite \
  "SELECT confidence_tier, COUNT(*) FROM validators GROUP BY confidence_tier"

# Stop everything (data preserved)
docker compose down

# Wipe state (CAUTION — drops the DB and cache volumes)
docker compose down -v
```

## Architecture notes

- The api process binds **container** port 8080. The Dockerfile rewrites
  the profile's `bind` from `127.0.0.1:8080` to `0.0.0.0:8080` at build
  time so the host's port mapping can reach it. Compose maps host port
  **8090** → container 8080 on `0.0.0.0:8090:8080` so the Vercel frontend
  can reach it over the public internet at `http://72.61.93.60:8090`.
- SQLite is single-writer: the `scanner` container is the only writer; api +
  scanner-disambiguate read (and disambiguate writes its own resolutions on
  the row it just pinged). Stay on this contract — concurrent writers will
  corrupt WAL.
- `scanner-disambiguate` runs under a compose **profile** so a plain
  `docker compose up -d` does not start it accidentally.

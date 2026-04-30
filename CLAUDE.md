# validator-map

Locate Solana mainnet validators at datacenter granularity so HFT traders can pick co-location facilities that minimise latency to top-stake validators.

## Repository layout

```
validator-map/
├── backend/             # Rust workspace — scanner + private HTTP API
├── frontend/            # Next.js UI consuming the API
├── docker-compose.yml   # backend stack only: api, scanner, scanner-disambiguate{,-ripe} (profile-gated). Frontend deploys on Vercel separately.
└── DEPLOY.md            # bootstrap + maintenance instructions
```

Each subproject has its own `CLAUDE.md` with detailed conventions:

- **Backend** (`backend/CLAUDE.md`): Rust workspace (5 crates, 2 binaries). Passive enrichment (rDNS, cloud ranges, iptoasn, MaxMind GeoLite2, RDAP, PeeringDB) plus on-demand active measurement (RIPE Atlas + Globalping with adaptive narrowing). Per-IP enrichment with split-deployment detection.
- **Frontend** (`frontend/CLAUDE.md`): Next.js 16 (App Router) + React 19 + Tailwind v4 + maplibre-gl. Bento layout, server-side data fetching, client-side drawer.

## Working in this repo

- **Backend (local):** `cd backend && cargo build --all && cargo test --all`. Run the API: `cargo run --bin validator-map-api`. Run the scanner once: `cargo run --bin validator-map-scanner -- --once`.
- **Frontend (local):** `cd frontend && pnpm install && pnpm dev` (port 3000, proxies to backend on `127.0.0.1:8080`).
- **Backend stack (Docker):** `docker compose up -d` from the repo root brings up the API on host port `8090` plus the scheduled scanner. The frontend runs on Vercel and reaches the API via `BACKEND_URL`; for local UI dev use `pnpm dev` in `frontend/`. See `DEPLOY.md`.
- The two halves are decoupled: backend produces JSON; frontend consumes it via a private Next.js boundary. No shared build system.

## Git

Use [gitmoji](https://gitmoji.dev/) as commit message prefixes. Examples: `✨ Add arbitrage instruction`, `🐛 Fix profit check overflow`, `♻️ Refactor DEX CPI dispatch`, `✅ Add unit tests for config validation`.

## CLAUDE.md maintenance

These files describe the **current** state of the project. Update them when the architecture changes; do not add changelogs, status lines, dated milestones, or open-question lists — that information belongs in commits and PRs.

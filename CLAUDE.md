# validator-map

Locate Solana mainnet validators at datacenter granularity so HFT traders can pick co-location facilities that minimize latency to top-stake validators.

## Repository layout

```
validator-map/
├── backend/    
└── frontend/  
```

Each subproject has its own `CLAUDE.md` with detailed conventions:

- **Backend** (`backend/CLAUDE.md`): Rust workspace (5 crates, 2 binaries), full pipeline — Phase 1 passive enrichment (rDNS, cloud ranges, iptoasn, MaxMind GeoLite2, RDAP, PeeringDB) plus Phase 2 active measurement (RIPE Atlas + Globalping with adaptive narrowing). Per-IP enrichment with split-deployment detection.
- **Frontend** (`frontend/CLAUDE.md`): Next.js 16 (App Router) + React 19 + Tailwind v4 + maplibre-gl. Bento layout, server-side data fetching, client-side drawer.

## Working in this repo

- **Backend:** `cd backend && cargo build --all && cargo test --all`. Run the API: `cargo run --bin validator-map-api`. Run the scanner once: `cargo run --bin validator-map-scanner -- --once`.
- **Frontend:** `cd frontend && pnpm install && pnpm dev` (port 3000, proxies to backend on 127.0.0.1:8080).
- The two halves are decoupled: backend produces JSON; frontend consumes it via a private Next.js boundary. No shared build system.

## Status

- **Backend:** scanner + API both ship. SQLite-backed, 60 tests pass (53 pipeline + 7 storage), `cargo clippy --all` and `cargo +nightly fmt --check` clean. Live API serves 756 validators from a recent mainnet scan (id=13, 2026-04-29).
- **Frontend:** Bento UI with hero, stats strip, world map (cluster donuts via maplibre), top-facilities cells, hosting concentration alert, country/tier filters, full validator list, validator drawer with active-ping table. `pnpm build` and `pnpm lint` pass.

## Git

Use [gitmoji](https://gitmoji.dev/) as commit message prefixes. Examples: `✨ Add arbitrage instruction`, `🐛 Fix profit check overflow`, `♻️ Refactor DEX CPI dispatch`, `✅ Add unit tests for config validation`.

## CLAUDE.md Maintenance

**REQUIRED**: Update this file when making significant architecture changes.

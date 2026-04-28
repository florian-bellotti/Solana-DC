# validator-map

Locate Solana mainnet validators at datacenter granularity so HFT traders can pick co-location facilities that minimize latency to top-stake validators.

## Repository layout

```
validator-map/
├── backend/    
└── frontend/  
```

Each subproject has its own `CLAUDE.md` with detailed conventions:

- **Backend** (`backend/CLAUDE.md`): Rust workspace, avnu coding conventions, MVP pipeline (passive enrichment + RIPE Atlas).
- **Frontend** (`frontend/`): not yet scaffolded. Stack and conventions to be decided.

## Working in this repo

- Cargo commands run from `backend/`. Example: `cd backend && cargo test --all`.
- Frontend tooling will be added once the stack is chosen.
- The two halves are decoupled: backend produces JSON; frontend consumes it. No shared build system.

## Status

- Backend MVP scaffolding: workspace + 3 crates compile, CLI fetches `getClusterNodes` from mainnet-beta and emits JSON Resolutions. Enrichers (rDNS, RDAP, PeeringDB, cloud ranges, GeoIP) and the RIPE Atlas measurement step are not yet wired.
- Frontend: empty placeholder.

## Git

Use [gitmoji](https://gitmoji.dev/) as commit message prefixes. Examples: `✨ Add arbitrage instruction`, `🐛 Fix profit check overflow`, `♻️ Refactor DEX CPI dispatch`, `✅ Add unit tests for config validation`.

## CLAUDE.md Maintenance

**REQUIRED**: Update this file when making significant architecture changes.

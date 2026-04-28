# CLAUDE.md

This file provides guidance to Claude Code when working with code in this repository.

For full coding conventions and detailed patterns, see `docs/coding-style.md`.

## Language

All code, comments, documentation, variable names, commit messages, and PR descriptions must be in **English**.

## Build & Development Commands

```bash
cargo build                              # Build entire workspace
cargo build -p <crate-name>             # Build specific crate
cargo build --bin <binary-name> --release # Build release binary
cargo test --all                         # Run all tests
cargo test -p <crate-name>              # Run tests for a crate
cargo test -p <crate-name> <test_name>  # Run a single test
cargo +nightly fmt                       # Format code (nightly required)
cargo +nightly fmt --check               # Check formatting
cargo clippy --all                       # Lint
```

## Rust Edition & Toolchain

- **Edition**: 2021 (new library-only crates may use 2024)
- **Resolver**: Always `"2"` in workspace root (never at crate level)
- **Nightly**: Required only for `cargo fmt` (unstable rustfmt features)
- **No rust-toolchain.toml**: Toolchain managed externally

## Workspace Structure

Cargo workspaces with crates under `crates/`. Root contains `Cargo.toml`, `rustfmt.toml`, `Dockerfile`, `.cargo/config.toml` (dev env vars), `profiles/` (JSON config).

Crate roles: `-service` (binary entry point), `-common` (shared library), `-rpc`/`-api` (HTTP/JSON-RPC server), `-execution` (business logic), `-cli` (clap-based CLI).

## Cargo.toml Conventions

- **Workspace root**: `resolver = "2"`, `members = ["crates/*"]`, all deps centralized in `[workspace.dependencies]` with exact versions
- **Crate-level**: `version.workspace = true`, `edition.workspace = true`, use `{ workspace = true, features = [...] }` for deps
- **Internal crates**: `{ path = "../my-common" }`
- **Private git crates**: `{ git = "ssh://git@github.com/avnu-labs/...", tag = "v2.7.0" }`

### Dependency Rules

- **Exact pinning** for all versions: `"1.0.98"`, never `"1.0"` or `"^1"`
- **Git deps**: Use `tag = "vX.Y.Z"` for stable, `branch = "main"` for internal active dev
- **No custom profiles**: Never add `[profile.dev]` or `[profile.release]`

### Feature Flags

- Gate optional deps: `coingecko = ["dep:avnu-coingecko"]`
- Gate test utils: `testing = ["dep:testcontainers"]` with `my-crate = { path = ".", features = ["testing"] }` in dev-deps
- Use `spawn_conditional` for feature-gated services

## Code Style (rustfmt.toml)

```toml
unstable_features = true
max_width = 160
match_block_trailing_comma = true
newline_style = "Unix"
chain_width = 120
tab_spaces = 4
imports_granularity = "Module"
reorder_impl_items = true
group_imports = "StdExternalCrate"
use_field_init_shorthand = true
```

Key: 160 char width, module-level imports, `StdExternalCrate` grouping (std > external > local).

## Naming Conventions

- Types/Structs/Enums: `PascalCase`
- Functions/Methods/Variables: `snake_case`
- Constants: `SCREAMING_SNAKE_CASE`
- Module files: `snake_case`
- No section comments (`// ====` or `// --- Section ---`) - use module structure instead

## Module Organization

Use `mod.rs` convention (not file-based approach):

```rust
// In mod.rs: only declarations and re-exports, no logic
mod event;
pub use event::*;

mod storage;
pub use storage::*;
```

Directory convention for endpoints:
- `mod.rs` = declarations + re-exports only
- `dto.rs` = query params, response types, validation helpers + tests
- Feature files = HTTP handlers + tests

## Error Handling

### `thiserror` (library crates) + `anyhow` (binary crates)

```rust
#[derive(Debug, Error)]
pub enum Error {
    #[error("internal error {0}")]
    Internal(String),
    #[error(transparent)]
    Database(#[from] avnu_database::Error),
}
```

- Use `#[error(transparent)]` + `#[from]` for upstream error wrapping
- Manual `From` impls when conversion needs pattern matching
- Service-level: `pub type Error = anyhow::Error;`
- **Never leak internal errors** in HTTP/RPC responses - return generic "Internal error"

## Architecture Patterns

### Service Trait

```rust
#[async_trait]
pub trait Service {
    const NAME: &'static str;
    type Context: Clone + Send;
    async fn new(context: Self::Context) -> Self;
    async fn run(self) -> Result<(), Error>;
}
```

Managed by `ServiceManager` (thread-isolated) or `TokioServiceManager` (shared runtime). Auto-restarts on failure.

### Context Pattern

```rust
#[derive(Clone)]
pub struct Context {
    pub configuration: Configuration,
    pub database: DatabaseClient,
    pub starknet: StarknetClient,
    pub messages: Messages<Message>,
}
```

Created via `Context::load()`. Implements `Clone`. Passed to all services.

### Configuration via `envy`

```rust
let config = envy::prefixed("APP_").from_env::<Configuration>()?;
```

Nested config with `serde_with::with_prefix!`. Profile JSON files in `profiles/` loaded via `APP_PROFILE`.

## Logging & Observability

### Tracing (NEVER `log`)

```rust
use tracing::{info, warn, error, debug};

// In services, prefer the macro:
service_log!(info: "new block {}", last_block);
service_log!(error: "{}", e);
```

### Metrics

```rust
metric!(counter[execution_request] = 1, method = "execute");
metric!(histogram[execution_latency] = duration.as_millis(), method = "process");
metric!(gauge[block_number] = last_block);
```

## Testing

### Test Naming (MANDATORY)

```
should_<action>_when_<condition>
```

**NEVER use `test_` prefix.**

### Test Structure (MANDATORY)

`#[cfg(test)] mod tests` at bottom of file. Nested modules per function. Given/When/Then comments inside each test body:

```rust
#[cfg(test)]
mod tests {
    use super::*;
    mod parse_address {
        use super::*;
        #[test]
        fn should_return_felt_when_valid_hex() {
            // Given
            let input = "0x123";
            // When
            let result = parse_address(input);
            // Then
            assert!(result.is_ok());
        }
    }
}
```

### rstest Parameterized Tests

ALWAYS group by outcome - never mix success/error cases in the same function:

```rust
#[rstest]
#[case::valid_hex(vec!["0x123", "0x456"], 2)]
fn should_parse_valid_signature_when(#[case] input: Vec<&str>, #[case] expected: usize) { ... }

#[rstest]
#[case::empty(vec![])]
fn should_reject_invalid_signature_when(#[case] input: Vec<&str>) { ... }
```

For HTTP endpoints, group by status code: `should_return_400_when`, `should_return_401_when`.

### Test Pragmatism

- Test each behavior once at the lowest level
- Don't re-test dependencies
- Avoid trivial tests (constructors, getters)
- No external mocking frameworks - use trait-based manual mocks with `#[cfg(feature = "testing")]`

## Docker

Multi-stage build with distroless runtime:

```dockerfile
FROM rust:1.89 as builder
WORKDIR /build
COPY ./ .
RUN cargo build --bin my-service --release

FROM gcr.io/distroless/cc-debian12
COPY --from=builder /build/target/release/my-service service
COPY profiles ./profiles
CMD ["./service"]
```

- `BUILD_TOKEN` ARG for private git repos (omit for open-source)
- Runtime: `gcr.io/distroless/cc-debian12`
- Binary renamed to `service`

## What's NOT Done

- No `clippy.toml`, no crate-level lint attributes
- No pre-commit hooks, no Makefile
- No custom Cargo profiles
- No `.env.example` - use `.cargo/config.toml` for dev env vars
- Minimal doc comments - code is self-documenting
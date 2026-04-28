# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Language

The whole codebase is strictly in English. All comments, documentation, variable names, commit messages, and PR descriptions must be in English.

## Build & Development Commands

```bash
# Build entire workspace
cargo build

# Build specific crate
cargo build -p <crate-name>

# Build release binary
cargo build --bin <binary-name> --release

# Run tests
cargo test --all

# Run tests for a specific crate
cargo test -p <crate-name>

# Run a single test
cargo test -p <crate-name> <test_name>

# Format code (requires nightly for unstable features)
cargo +nightly fmt

# Check formatting
cargo +nightly fmt --check

# Lint
cargo clippy --all
```

## Rust Edition & Toolchain

- **Edition**: 2021 (new library-only crates may use 2024)
- **Resolver**: Always `"2"` in workspace root (never at crate level)
- **Nightly**: Required only for `cargo fmt` (unstable rustfmt features)
- **No rust-toolchain.toml**: Toolchain managed externally

## Workspace & Cargo.toml Conventions

### Workspace Structure

All projects use Cargo workspaces with crates organized under `crates/`:

```
project-root/
├── Cargo.toml          # Workspace root
├── Cargo.lock
├── CLAUDE.md
├── rustfmt.toml
├── Dockerfile          # Or Dockerfile_api + Dockerfile_indexer for multi-binary
├── .dockerignore
├── .cargo/config.toml  # Default env vars for local dev
├── profiles/           # JSON config profiles (mainnet.json, sepolia.json, etc.)
├── crates/
│   ├── <name>-service/     # Main binary entry point
│   ├── <name>-common/      # Shared library crate
│   └── <name>-<feature>/   # Feature-specific crates
└── .github/
    ├── dependabot.yml
    └── workflows/
```

Typical crate roles:
- **`-service`**: Binary entry point with `main.rs`, ServiceManager setup, tracing init
- **`-common`**: Shared library with types, macros, database collections, test utilities
- **`-rpc`** or **`-api`**: HTTP/JSON-RPC server, endpoints, DTOs, middleware
- **`-execution`**: Business logic, transaction processing
- **`-starknet`**: StarkNet client wrapper, types, encoding
- **`-cli`**: Command-line tool (clap-based)
- Re-export facade crate (e.g., `paymaster`, `avnu-liquidity`): Thin library re-exporting other crates

### Workspace Root Cargo.toml

```toml
[workspace]
resolver = "2"
members = ["crates/*"]

[workspace.package]
version = "1.0.0"
edition = "2021"

[workspace.dependencies]
# ALL dependencies centralized here with exact versions
tokio = "1.47.1"
serde = "1.0.228"
serde_json = "1.0.145"
anyhow = "1.0.100"
thiserror = "2.0.17"
# ...
```

### Crate-Level Cargo.toml

```toml
[package]
name = "my-crate"
version.workspace = true
edition.workspace = true

[dependencies]
tokio = { workspace = true, features = ["rt-multi-thread", "sync"] }
serde = { workspace = true, features = ["derive"] }

# Internal crates use path
my-common = { path = "../my-common" }

# Private avnu-labs crates use SSH git (with tag or branch)
avnu-common = { git = "ssh://git@github.com/avnu-labs/avnu-core", tag = "v2.7.0" }
```

### Dependency Version Strategy

- **Exact pinning** for all versions: `"1.0.98"`, never ranges like `"1.0"` or `"^1"`
- **Git dependencies**: Use `tag = "vX.Y.Z"` for stable deps, `branch = "main"` for actively developed internal deps
- **starknet-rs**: Always via git tag: `{ git = "https://github.com/xJonathanLEI/starknet-rs", tag = "starknet/v0.17.0" }`
- **No custom profiles**: Do not add `[profile.dev]` or `[profile.release]` sections

### Feature Flags

- Gate optional dependencies behind feature flags: `coingecko = ["dep:avnu-coingecko"]`
- Gate test utilities behind a `testing` or `test-utils` feature:

```toml
[features]
testing = ["dep:testcontainers"]

[dev-dependencies]
my-crate = { path = ".", features = ["testing"] }
```

- Gate optional services: `telegram = ["dep:teloxide"]`, `configuration = []`, `indexing = []`
- Use `spawn_conditional` at service level for feature-gated services:

```rust
services.spawn_conditional::<EkuboIndexerService>(config.enable_ekubo);
```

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

Key rules:
- **Wide lines**: 160 char max width (not the default 100)
- **Chain width**: 120 chars for method chains
- **Import grouping**: `StdExternalCrate` = std first, then external crates, then local crate
- **Import granularity**: `Module` level (one `use` per module path)
- **Trailing commas** in match blocks
- **Unix newlines** enforced
- **Field init shorthand** enabled
- `#[rustfmt::skip]` used selectively on complex trait bounds, option builders, and constant definitions

### Naming Conventions

- Types/Structs/Enums: `PascalCase`
- Functions/Methods/Variables: `snake_case`
- Constants: `SCREAMING_SNAKE_CASE`
- Module files: `snake_case`
- Associated constants: `const NAME: &'static str = "MyService"`

### Don't Use Section Comments

Avoid comments like `// ============` or `// --- Section ---` to delimit code sections. Use module structure and whitespace instead.

## Module Organization

### Module Style

Use `mod.rs` convention for all module directories (not the newer file-based approach):

```
src/
  core/
    mod.rs              # Module declarations and re-exports
    context/
      mod.rs            # Context struct definition
      configuration.rs  # Configuration loading
      profile.rs        # Profile loading
  http/
    mod.rs              # Route definitions
    middleware/
      mod.rs
    endpoints/
      mod.rs
      dto.rs            # DTOs (query params, response types)
      feature.rs        # HTTP handlers and tests
  indexer/
    mod.rs              # IndexerService generic
    exchanges/
      mod.rs
```

### Module Declaration Pattern

```rust
// In mod.rs: only declarations and re-exports
mod event;
pub use event::*;

mod storage;
pub use storage::*;
```

### Module Directory Convention (for endpoints)

- **`mod.rs`**: Only `mod` declarations and `pub use` re-exports (no logic)
- **`dto.rs`**: Internal structs (query params, response types), parsing/validation helpers, and their unit tests
- **Feature files**: Only HTTP handlers and their tests
- **`common/mod.rs`**: Shared DTOs used across endpoints (e.g., `ExecutionParameters`, `FeeMode`)
- **`validation/mod.rs`**: Request validation functions

## Error Handling

### Dual Approach: `thiserror` + `anyhow`

- **`thiserror`** for custom error enums in library crates (structured, convertible)
- **`anyhow`** for service-level error propagation (only in binary crates and CLI tools)
- Alternative: Some projects use `thiserror` exclusively (no `anyhow` at all), with a simple wrapper struct for service errors

### Error Enum Pattern

```rust
#[derive(Debug, Error)]
pub enum Error {
    #[error("internal error {0}")]
    Internal(String),
    #[error("encoding error {0}")]
    Encoding(String),
    #[error(transparent)]
    Database(#[from] avnu_database::Error),
    #[error(transparent)]
    Starknet(#[from] avnu_starknet::Error),
}
```

### Simple Wrapper Error (for leaf crates)

```rust
#[derive(Error, Debug)]
#[error("{0}")]
pub struct Error(String);
```

### Error Conversion

- Use `#[error(transparent)]` with `#[from]` for wrapping upstream errors
- Manual `From` impls when conversion needs logic (e.g., pattern matching on error variants):

```rust
impl From<ProviderError> for Error {
    fn from(value: ProviderError) -> Self {
        match value {
            ProviderError::StarknetError(StarknetError::InvalidTransactionNonce(v)) => Error::InvalidNonce(v),
            ProviderError::StarknetError(StarknetError::TransactionExecutionError(e)) => Error::Execution(e.execution_error),
            ProviderError::StarknetError(StarknetError::ContractNotFound) => Error::ContractNotFound,
            _ => Error::Starknet(value.to_string()),
        }
    }
}
```

- Use `?` operator extensively with `.map_err()` for conversions
- Service-level: `pub type Error = anyhow::Error;`

### Error-to-HTTP Mapping (for REST API crates with actix-web)

```rust
impl error::ResponseError for Error {
    fn error_response(&self) -> HttpResponse {
        let message = match self.status_code() {
            StatusCode::INTERNAL_SERVER_ERROR => ErrorResponse { message: "Internal error".to_string() },
            _ => ErrorResponse { message: self.to_string() },
        };
        HttpResponse::build(self.status_code()).json(message)
    }
}
```

Internal errors return generic "Internal error" message (never leak internals).

### Error-to-RPC Mapping (for JSON-RPC crates with jsonrpsee)

```rust
impl<'a> From<Error> for ErrorObject<'a> {
    fn from(value: Error) -> Self {
        match value {
            Error::TokenNotSupported => ErrorObject::borrowed(151, "An error occurred (TOKEN_NOT_SUPPORTED)", None),
            Error::InvalidAddress => ErrorObject::borrowed(150, "An error occurred (INVALID_ADDRESS)", None),
            Error::Execution(e) => ErrorObject::owned(156, "An error occurred (TRANSACTION_EXECUTION_ERROR)", Some(ExecutionError { execution_error: e })),
            _ => ErrorObject::owned(163, "An error occurred (UNKNOWN_ERROR)", Some(value.to_string())),
        }
    }
}
```

## Architecture Patterns

### Service Trait Pattern

Every long-running component implements the Service trait:

```rust
#[async_trait]
pub trait Service {
    const NAME: &'static str;
    type Context: Clone + Send;
    async fn new(context: Self::Context) -> Self;
    async fn run(self) -> Result<(), Error>;
}
```

Services are managed by `ServiceManager` which spawns them and auto-restarts on failure with 5-second delay. Two variants exist:
- **`ServiceManager`**: Each service gets its own OS thread + Tokio runtime (thread isolation for heavy services)
- **`LightServiceManager`** / **`TokioServiceManager`**: All services share a single Tokio runtime (lightweight for cooperative services)

```rust
let mut services = ServiceManager::new(context);
services.spawn::<TelegramMonitoringService>();
services.spawn::<SyncService>();
services.spawn_conditional::<EkuboIndexerService>(config.enable_ekubo);
services.wait()
```

### Context Pattern

Each binary crate has a `Context` struct holding configuration + initialized clients:

```rust
#[derive(Clone)]
pub struct Context {
    pub configuration: Configuration,
    pub database: DatabaseClient,
    pub starknet: StarknetClient,
    pub messages: Messages<Message>,
}

impl Context {
    pub fn new(configuration: Configuration) -> Context { ... }
    pub fn load() -> Result<Self, Error> {
        let configuration = Configuration::load()?;
        Ok(Self::new(configuration))
    }
}
```

Context is created via `Context::load()` or `Context::new()`. Implements `Clone`. Passed to services. May implement `Default` for test convenience.

### Configuration Pattern

`envy` crate for typed env var deserialization with `APP_` prefix:

```rust
let config = envy::prefixed("APP_").from_env::<Configuration>()?;
```

Nested config with `serde_with::with_prefix!`:

```rust
serde_with::with_prefix!(database "database_");
serde_with::with_prefix!(starknet "starknet_");
serde_with::with_prefix!(http "http_");

#[derive(Deserialize, Default, Clone, Debug)]
pub struct Configuration {
    pub profile: String,
    #[serde(flatten, with = "database")]
    pub database: Database,
    #[serde(flatten, with = "starknet")]
    pub starknet: Starknet,
    #[serde(flatten, with = "http")]
    pub http: Http,
}

impl Configuration {
    pub fn load() -> Result<Configuration, Error> {
        envy::prefixed("APP_").from_env::<Configuration>()
            .map_err(|err| Error::Configuration(err.to_string()))
    }
}
```

### Profile System

JSON profile files in `profiles/` directory (mainnet.json, sepolia.json, mainnet-dev.json, etc.). Contain contract addresses, feature flags, exchange configurations, environment-specific config. Loaded via `APP_PROFILE` env var.

```rust
impl Profile {
    pub fn load(path: &str) -> Result<Profile, Error> {
        let data = fs::read(path).map_err(|x| Error::Internal(x.to_string()))?;
        serde_json::from_slice(&data).map_err(|x| Error::Internal(x.to_string()))
    }
}
```

### Macro Patterns

Heavy use of declarative macros for boilerplate reduction.

#### Core Macros (from `avnu-common`)

- **`check!`** / **`service_check!`** - Error handling with logging and control flow:

```rust
// check! with explicit service name
check!(service = Self::NAME, self.fetch_block().await ; on error continue);
check!(service = Self::NAME, result ; on error { last_block = processed; break });

// service_check! auto-injects <Self>::NAME
let block = service_check!(self.fetch_new_block().await ; on error continue);
service_check!(self.flush(last_block, &docs).await ; on error continue);
service_check!(self.indexer.flush(last_block).await ; on error {});
```

- **`metric!`** - OpenTelemetry metrics emission through tracing:

```rust
metric!(counter[execution_request] = 1, method = "execute");
metric!(histogram[execution_latency] = duration.as_millis(), method = "process");
metric!(gauge[block_number] = last_block);
metric!(on error result => counter[rpc_request_error] = 1);
```

- **`measure_duration!`** - Timing wrapper:

```rust
let (result, duration) = measure_duration!(some_async_call().await);
metric!(histogram[call_latency] = duration.as_millis());
```

- **`enum_dispatch!`** - Enum variant method forwarding:

```rust
pub fn sender_address(&self) -> Address {
    enum_dispatch!(self {
        Self::V0(x) => x.contract_address,
        Self::V1(x) | Self::V3(x) => x.sender_address
    })
}
```

- **`task!`** - Creates `BoxFuture` closures for `ConcurrentExecutor`:

```rust
executor.push(task!(|ctx| { ctx.process_item(item).await }));
```

#### Service Macros (from `avnu-service`)

- **`service_log!`** - Logging with automatic service name context:

```rust
service_log!(info: "new block {}", last_block);
service_log!(error: "{}", e);
```

- **`send_message!`** / **`send_message_one!`** / **`send_message_blocking!`** - Inter-service messaging:

```rust
send_message!(self.context.messages => Message::NewBlock(block_metadata));
send_message_one!(self.context.messages => Message::IndexToken(address));
```

- **`receive_message!`** - Receives next message from subscription:

```rust
let msg = receive_message!(self.messages);
```

- **`declare_message_identity!`** - Implements MessageIdentity trait for a service:

```rust
declare_message_identity!(ExchangeIndexerService);
```

- **`as_message!`** - Implements From + AsMessage for enum variant dispatch:

```rust
as_message!(Message::TelegramError => TelegramNotifyMessage);
```

#### Database Macros (from `avnu-database`)

- **`declare_client!`** - Database client declaration:

```rust
declare_client!(MyService [ database: my_database ]);
```

- **`declare_document_collection!`** - MongoDB collection with migrations/indexes:

```rust
declare_document_collection!(
    MyModel [
        name: my_models,
        collection: my_models,
        state: BlockIndexedState<()>,
        migration: |m| m
            .with_index(doc! { "field_a": 1, "field_b": 1 })
            .with_index(doc! { "field_c": 1 })
    ]
);
```

- **`declare_large_document_collection!`** - Same but with `LargeStateStorage`
- **`declare_state_view_collection!`** - Implements `StateView` trait

#### Domain-Specific Macros (project-local patterns)

Projects define additional macros for domain-specific boilerplate:

```rust
// Exchange-related (liquidity-indexer)
declare_exchange!(JediSwap);
declare_exchange_indexer!(Ekubo [ name: ekubo ]);
declare_events!(JediSwapEvent { PairCreated => ..., Swap => ... });
declare_exchange_indexer_collections!(JediSwap [ collection: jediswap ]);

// RPC instrumentation (paymaster)
instrument_method!(build_transaction(ctx, params));

// Test helpers (liquidity-indexer)
let event = test_event!(keys: ["0x..."], data: ["0x..."]);
let storage = storage!["0x...": "0x..."];
let f = felt!("0x123");
```

### Newtype Pattern with Deref

Wrap external types with newtypes:

```rust
struct StarknetRPCClient(JsonRpcClient<HttpTransport>);
impl Deref for StarknetRPCClient {
    type Target = JsonRpcClient<HttpTransport>;
    fn deref(&self) -> &Self::Target { &self.0 }
}
```

Used extensively for:
- Database clients (`CachedBlocksClient` wrapping `BlocksClient`)
- Transaction types (`InvokeTransactionV3` wrapping native type)
- Sessions (`Session` wrapping `ClientSession`)
- API types (`APIKey` wrapping `String`)
- Pool types with `DerefMut` when mutation needed

### Builder Pattern (Typestate)

For complex construction, use typestate builders:

```rust
pub struct TransactionBuilder<'a, State> { ... }
pub struct NeedsTransaction;
pub struct HasTransaction(TransactionKind);
```

Required parameters go in constructor or state-transition methods. Optional parameters via generic impl block.

Other builder patterns used:
- **`CalldataBuilder`**: Encode calldata fields into `Vec<Felt>`
- **`ClientBuilder<C>`**: Build database clients from connection strings
- **`MigrationBuilder<T>`**: Declare indexes and migrations for collections
- **`MessageReceiverBuilder<T>`**: Chain subscriptions for pub/sub messaging
- **`TypeBuilder`** / **`StructDefinitionBuilder`**: Build StarkNet typed data definitions

### Trait-Based Mocking with Enum Dispatch

Instead of `dyn Trait`, use enums with feature-gated mock variants:

```rust
pub enum PriceClient {
    #[cfg(feature = "testing")]
    Mock(Arc<dyn MockPriceOracle>),
    AVNU(AVNUPriceOracle),
    Coingecko(CoingeckoPriceClient),
}
```

Also used for: `LockLayer`, `SponsoringClient`, `PragmaOracle`.

Mock traits provide default `unimplemented!()` for all methods, override only what's needed:

```rust
pub trait MockPriceOracle: 'static + Send + Sync + Debug {
    fn new() -> Self where Self: Sized;
    async fn fetch_token(&self, _address: Felt) -> Result<TokenPrice, Error> { unimplemented!() }
}
```

### From/Into Conversions

Extensive use of `From` trait implementations for converting between layers:
- RPC types -> execution types (bidirectional)
- External types -> internal types
- StarkNet native types -> wrapped newtypes
- DTOs: domain -> response via `From`

### Type Aliases for Clarity

```rust
pub type Felt = starknet::core::types::Felt;
pub type Address = Felt;
pub type Calldata = Vec<Felt>;
pub type Signature = Vec<Felt>;
pub type ContractAddress = Felt;
pub type Error = anyhow::Error;
pub type StarknetAccount = SingleOwnerAccount<StarknetClient, LocalWallet>;
```

### Circuit Breaker / Fallback Pattern

`WithFallback<T>` wraps multiple providers with `failsafe` circuit breakers:

```rust
pub struct WithFallback<T> { values: Vec<Fallback<T>> }

// Build with multiple alternatives
let client = WithFallback::new()
    .with(primary_provider)
    .with(fallback_provider)
    .build();

// call() - uses first available
// call_all() - tries all until one succeeds
```

Used for StarkNet RPC clients with automatic failover. The `call_with_fallback!` macro simplifies method delegation:

```rust
macro_rules! call_with_fallback {
    ($self:ident . $method:ident ( $($arg:expr),* )) => {
        $self.0.call(|x| async move { x.$method( $($arg),* ).await }).await
    };
}
```

### SyncValue Pattern

Thread-safe cached value with stale/expired semantics:

```rust
pub struct SyncValue<T>(Arc<RwLock<Expirable<T>>>);
// read_or_refresh() - returns cached if fresh, else refreshes
// read_or_refresh_with_ttl() - same but with dynamic TTL
```

### ConcurrentExecutor Pattern

Worker-pool based concurrent task executor:

```rust
let mut executor = ConcurrentExecutor::new(context, n_workers);
executor.push(task!(|ctx| { ctx.process(item).await }));
let results: Vec<R> = executor.execute().await?;
```

### Generic Indexer Pattern

Generic `IndexerService<I: Indexer>` where new exchange/data source implementations only need to implement the `Indexer` or `ExchangeIndexerProcessor` trait:

```rust
#[async_trait]
pub trait Indexer: Send + Sync {
    type Context;
    const NAME: &'static str;
    const SYNC_PRECONFIRMED_BLOCK: bool;
    type Data: DocumentCollection + StatefulCollection<State = BlockIndexedState<()>>;
    // ...
}

// New exchange = just implement the processor trait
#[async_trait]
pub trait ExchangeIndexerProcessor: Send + Sync { ... }
```

## Logging & Observability

### Tracing (NOT log)

Always use `tracing` crate, never `log`:

```rust
use tracing::{info, warn, error, debug};

// Setup
let fmt_layer = tracing_subscriber::fmt::layer()
    .with_ansi(false)
    .with_filter(LevelFilter::INFO);
let registry = Registry::default()
    .with(Metric::layer())
    .with(fmt_layer);
tracing::subscriber::set_global_default(registry)?;
```

### Structured Logging

```rust
// Via service_log! macro (preferred in services)
service_log!(info: "new block {}", last_block);
service_log!(error: "{}", e);

// Via tracing directly (with target)
tracing::info!(target: "service_manager", "starting service {}", T::NAME);

// With structured fields
tracing::info!(service = Self::NAME, "processing block {}", block_number);
```

### Metrics

Custom `metric!` macro emitting OpenTelemetry metrics through tracing:

```rust
metric!(counter[execution_request] = 1, method = "execute");
metric!(histogram[execution_latency] = duration.as_millis(), method = "process");
metric!(gauge[block_number] = last_block);
metric!(on error result => counter[rpc_request_error] = 1);
```

### Performance Measurement

```rust
let (result, duration) = measure_duration!(some_async_call().await);
metric!(histogram[call_latency] = duration.as_millis());
```

### Instrumentation (for RPC/public methods)

```rust
#[instrument(name = "paymaster_buildTransaction", skip(self, ext, params),
    fields(params = %serde_json::to_string(&params).unwrap_or_else(|_| "INVALID_JSON".into())))]
pub async fn build_transaction(&self, ext: &Extensions, params: BuildTransactionRequest) -> Result<BuildTransactionResponse, Error> { ... }
```

For RPC servers, use `instrument_method!` macro to combine metric counting + duration measurement + error logging:

```rust
instrument_method!(build_transaction(ctx, params));
```

### OpenTelemetry Setup

- **Metrics**: OTLP HTTP exporter with binary protobuf, 30-second export interval
- **Traces**: OTLP HTTP exporter
- **Logs**: OTLP HTTP exporter
- Configured via `Metric::layer()`, `Tracer::layer(service_name)`, `Logger::layer()` from `avnu-common`

## Testing

### Test Organization

- Unit tests: `#[cfg(test)] mod tests` at bottom of source files
- No separate `tests/` directory for most projects
- Test fixtures: JSON files in `resources/testing/` or `tests/` subdirectories

### Test Naming (MANDATORY)

```
should_<action>_when_<condition>
```

Examples: `should_return_nonce_when_valid_address`, `should_reject_when_invalid_hex`

**NEVER use `test_` prefix.**

### Test Structure (MANDATORY)

Given/When/Then comments inside test body. Nested modules per function:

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

        #[test]
        fn should_return_error_when_invalid_hex() {
            // Given
            let input = "not_hex";

            // When
            let result = parse_address(input);

            // Then
            assert!(result.is_err());
        }
    }
}
```

### Async Tests

```rust
#[tokio::test]
async fn should_index_block_when_new_events() { ... }

// For actix-web endpoints
#[actix_rt::test]
async fn should_return_200_when_valid_request() { ... }
```

### Test Pragmatism

Write tests that provide real value. Avoid over-testing:

- **Test each behavior once** at the lowest level where it occurs
- **Don't re-test dependencies**: If function B calls function A, only test B's happy path with A succeeding. A's error cases are already covered by A's own tests
- **Avoid trivial tests**: Don't test constructors, getters, or obvious things
- **Focus on boundaries**: Test edge cases at the lowest level, not at every layer

**Rule of thumb**: If a test failure would point you to a dependency's code rather than the function being tested, the test is redundant.

### rstest Parameterized Tests

Use `rstest` for parameterized tests, ALWAYS grouped by outcome:

```rust
// Split by success/error - NEVER mix in same function
#[rstest]
#[case::valid_hex(vec!["0x123", "0x456"], 2)]
#[case::single_element(vec!["0x123"], 1)]
fn should_parse_valid_signature_when(#[case] input: Vec<&str>, #[case] expected_len: usize) {
    let result = parse_signature(&input.into_iter().map(String::from).collect::<Vec<_>>());
    assert_eq!(result.unwrap().len(), expected_len);
}

#[rstest]
#[case::empty(vec![])]
#[case::decimal_rejected(vec!["123", "456"])]
fn should_reject_invalid_signature_when(#[case] input: Vec<&str>) {
    let result = parse_signature(&input.into_iter().map(String::from).collect::<Vec<_>>());
    assert!(result.is_err());
}
```

For HTTP endpoints, group by status code:

```rust
#[rstest]
#[case::invalid_field(json!({ "field": "invalid" }))]
#[actix_rt::test]
async fn should_return_400_when(#[case] payload: serde_json::Value) { ... }

#[rstest]
#[case::unauthorized(json!({ ... }))]
#[actix_rt::test]
async fn should_return_401_when(#[case] payload: serde_json::Value) { ... }
```

### Test Utilities

- Feature-gated `testing` module in shared crates (behind `testing` or `test-utils` feature)
- `testcontainers` for MongoDB and Starknet devnet
- Custom mock traits with `#[cfg(feature = "testing")]` gated enum variants
- `TestFixtures` struct with factory methods for creating test data
- `TestContext` / `TestEnvironment` struct for integration test setup
- No external mocking frameworks - use trait-based manual mocks

```rust
pub struct TestFixtures;
impl TestFixtures {
    pub const ENCRYPTION_KEY: &'static str = "test_encryption_key_32_chars_min";
    pub fn create_customer() -> Customer { ... }
    pub fn create_api_key(customer_id: Uuid) -> ApiKey { ... }
}
```

### Integration Tests

- Use `testcontainers` with real MongoDB instances (replica set)
- `MongoTestClient` or `TestContext` wrapping container + client
- JSON fixtures loaded from `tests/` or `resources/testing/` directories
- `#[ignore]` for tests requiring live external services
- `setup_mongo()` helper returning container + client

```rust
pub struct MongoTestClient {
    client: Client,
    _container: ContainerAsync<GenericImage>,
}

impl MongoTestClient {
    pub async fn new() -> Self {
        let container = GenericImage::new("mongodb/mongodb-community-server", "latest")
            .with_exposed_port(27017.tcp())
            .with_wait_for(WaitFor::seconds(2))
            .with_cmd(["mongod", "--replSet", "rs0"])
            .start().await.unwrap();
        // init replica set...
    }
}
```

## Database (MongoDB)

### Client Declaration

```rust
declare_client!(MyService [ database: my_database ]);
```

### Collection Declaration

```rust
declare_document_collection!(
    MyModel [
        name: my_models,
        collection: my_models,
        state: BlockIndexedState<()>,
        migration: |m| m
            .with_index(doc! { "field_a": 1, "field_b": 1 })
            .with_index(doc! { "field_c": 1 })
    ]
);
```

Filtered collections (sharing a physical collection with a filter):

```rust
declare_document_collection!(JediSwapPools [
    name: jediswap_pools,
    collection: pools,
    state: BlockIndexedState<()>,
    filter: doc!{ "exchange.name": JediSwap::NAME },
    migration: |m| m.with_index(doc! { "exchange.name": 1, "version.block": 1 })
]);
```

### Key Patterns

- **`ReadCollection`** and **`WriteCollection`** async traits for querying and writing
- **`StatefulCollection`** trait with `freeze_state` / `read_state` / `watch_state` / `snapshot_state` / `load_snapshot` for tracking indexing progress
- **`DocumentCollection`** trait with `insert_many_and_freeze` / `update_or_insert_many_and_freeze` for transactional operations
- **Session-based transactions** for atomic multi-document operations:

```rust
let mut session = client.session(None).await?;
session.start_transaction().await?;
MyModel::insert_many_with_session(&mut session, &documents).await?;
MyModel::freeze_state_with_session(&mut session, state).await?;
session.commit_transaction().await?;
```

- **`Blob` storage** (GridFS) for large documents/snapshots
- **Change streams** via `Watcher<T>` for real-time updates:

```rust
let mut watcher: Watcher<BlockMetadata> = Block::watch_state(&context.blocks).await?;
while let Some(result) = watcher.next().await { ... }
```

- **Migration at startup** via `MigrationService::run(&context)`:

```rust
pub struct MigrationService;
impl MigrationService {
    pub async fn run(ctx: &Context) -> Result<(), Error> {
        Customer::migrate(&ctx.database).await?;
        ApiKey::migrate(&ctx.database).await?;
        Ok(())
    }
}
```

### Caching with moka

Thread-safe concurrent cache for frequently accessed data:

```rust
pub struct ApiKeys {
    api_keys: Cache<Address, ApiKey>,
    api_keys_by_id: Cache<Uuid, ApiKey>,
    paymaster_database: PaymasterClient,
}
```

## HTTP Server (actix-web)

For REST API services, use actix-web:

```rust
HttpServer::new(move || {
    App::new()
        .app_data(context.clone())
        .wrap(Logger::new(...))
        .wrap(Cors::permissive())
        .route("/health", web::get().to(public::get_health_endpoint))
        .service(
            web::scope("/api/v1")
                .wrap(jwt_auth)
                .route("/customer", web::get().to(dashboard::get_customer))
        )
})
```

### Middleware Patterns

- JWT auth via `actix_web_httpauth::middleware::HttpAuthentication`
- Custom API key guard implementing actix `Transform` + `Service` traits
- `AuthenticatedUser` extractor implementing `FromRequest`
- CORS via `actix_cors::Cors::permissive()`

### Pagination

```rust
pub struct PaginationQuery {
    pub page: u64,
    pub size: u64,
}
impl PaginationQuery {
    pub const MAX_SIZE: u64 = 100;
    pub fn clamped_size(&self) -> u64 { self.size.min(Self::MAX_SIZE) }
    pub fn skip(&self) -> u64 { self.page * self.clamped_size() }
}

pub struct Page<T> {
    pub content: Vec<T>,
    pub size: u64,
    pub number: u64,
    pub total_elements: u64,
    pub total_pages: u64,
}
```

## JSON-RPC Server (jsonrpsee)

For RPC services, use jsonrpsee:

```rust
#[rpc(server, client)]
pub trait PaymasterAPI {
    #[method(name = "paymaster_health", with_extensions)]
    async fn health(&self) -> Result<bool, Error>;

    #[method(name = "paymaster_buildTransaction", with_extensions)]
    async fn build_transaction(&self, params: BuildTransactionRequest) -> Result<BuildTransactionResponse, Error>;
}
```

### Server Setup with Tower Middleware

```rust
let http_middleware = ServiceBuilder::new()
    .layer(CorsLayer::permissive())
    .layer(AuthenticationLayer)
    .layer(ProxyGetRequestLayer::new("/health", "paymaster_health")?);

let rpc_middleware = RpcServiceBuilder::new().layer_fn(PayloadFormatter::new);

let server = ServerBuilder::default()
    .max_connections(1024)
    .http_only()
    .set_http_middleware(http_middleware)
    .set_rpc_middleware(rpc_middleware)
    .build(url).await?;
```

## Inter-Service Communication

### Message System

Custom `Messages<T>` pub/sub using `tokio::sync::mpsc`:

```rust
#[derive(Clone, Debug)]
pub enum Message {
    NewBlock(BlockMetadata),
    NewPendingBlock(Box<Block>),
    IndexToken(Address),
    TelegramError(TelegramNotifyMessage),
}
```

### Publishing

```rust
send_message!(self.context.messages => Message::NewBlock(block_metadata));
send_message_one!(self.context.messages => Message::IndexToken(address));  // to one random subscriber
send_message_blocking!(self.context.messages => message);  // blocks until all subscribers receive
```

### Subscribing

```rust
let mut receiver = context.messages
    .receiver::<Self>()
    .subscribe_to::<SyncService>()
    .subscribe_to::<NotifierService>()
    .build()
    .await;
```

### Receiving with Batching

```rust
// Drain queue and take last message of a type
let queued = self.messages.receive_until(|x| matches!(x, Message::NewBlock(_))).await;
```

## Docker

### Multi-Stage Build Pattern

```dockerfile
FROM rust:1.89 as builder
ARG BUILD_TOKEN
RUN git config --global --add url."https://avnu:$BUILD_TOKEN@github.com/avnu-labs".insteadOf ssh://git@github.com/avnu-labs
WORKDIR /build
COPY ./ .
RUN cargo build --bin my-service --release

FROM gcr.io/distroless/cc-debian12
COPY --from=builder /build/target/release/my-service service
COPY profiles ./profiles
CMD ["./service"]
```

Key conventions:
- Builder: `rust:1.89+` (keep updated)
- `BUILD_TOKEN` ARG for private git repo access via URL rewriting (omit for open-source projects)
- Runtime: `gcr.io/distroless/cc-debian12` (minimal, no shell)
- Binary renamed to just `service`
- Copy `profiles/` directory for runtime config (when present)
- `.dockerignore`: exclude `.github`, `target`

For projects with multiple binaries, use separate Dockerfiles: `Dockerfile_api`, `Dockerfile_indexer`.

## CI/CD

### GitHub Actions

All projects use shared reusable workflows from `avnu-labs/avnu-ci`:

```yaml
# .github/workflows/branch.yml (PRs)
name: Check Branch
on: pull_request
jobs:
  check-branch:
    uses: avnu-labs/avnu-ci/.github/workflows/rust_branch.yaml@main
    secrets: inherit

# .github/workflows/main.yml (push to main)
name: Check Main
on:
  push:
    branches: [main]
jobs:
  check-main:
    uses: avnu-labs/avnu-ci/.github/workflows/rust_main.yaml@main
    with:
      service: my-service-name
    secrets: inherit

# .github/workflows/release.yml (semver tags)
name: Release
on:
  push:
    tags: ['v[0-9]+.[0-9]+.[0-9]+']
jobs:
  release:
    uses: avnu-labs/avnu-ci/.github/workflows/rust_release.yaml@main
    secrets: inherit
```

### Dependabot

```yaml
# .github/dependabot.yml
version: 2
updates:
  - package-ecosystem: "cargo"
    directory: "/"
    schedule:
      interval: "weekly"
```

## What's NOT Done (No Config Exists)

- No `clippy.toml` - clippy uses defaults via shared CI
- No `#![deny(...)]` or `#![warn(...)]` crate-level lint attributes
- No pre-commit hooks (no `.pre-commit-config.yaml`, no husky)
- No Makefile
- No custom Cargo profiles (`[profile.dev]` / `[profile.release]`)
- No `.env.example` files - use `.cargo/config.toml` for default dev env vars
- Minimal doc comments - code is mostly self-documenting with sparse inline comments

## Key Dependencies (Common Stack)

| Category | Crate | Usage |
|----------|-------|-------|
| Async Runtime | `tokio` | Multi-threaded runtime, channels, time, sync |
| Serialization | `serde`, `serde_json`, `serde_with` | Derive, custom serializers, prefix macros |
| HTTP Client | `reqwest` | HTTP client with JSON feature |
| HTTP Server | `actix-web` | REST API server |
| RPC Server | `jsonrpsee` | JSON-RPC server with macros |
| RPC Middleware | `tower`, `tower-http` | Service layers, CORS |
| Database | `mongodb` | MongoDB driver (with `dns-resolver` feature) |
| Caching | `moka` | Thread-safe concurrent cache (with `sync` feature) |
| Resilience | `failsafe` | Circuit breaker pattern |
| Error Handling | `thiserror` | Custom error derive (all crates) |
| Error Handling | `anyhow` | Service-level errors (binary crates only) |
| Observability | `tracing`, `tracing-subscriber` | Structured logging |
| Observability | `opentelemetry`, `opentelemetry-otlp`, `tracing-opentelemetry` | Metrics/traces export via OTLP |
| Blockchain | `starknet` (git) | StarkNet provider, types, crypto |
| Async Traits | `async-trait` | Async trait support |
| Config | `envy` | Env var deserialization |
| Testing | `testcontainers` | Docker-based test containers |
| Testing | `rstest` | Parameterized tests |
| Testing | `wiremock` | HTTP mocking (where needed) |
| Math | `bigdecimal`, `ethnum`, `num-traits` | Arbitrary precision, 256-bit integers |
| Crypto | `sha3`, `hex`, `base64` | Hashing and encoding |
| Macros | `paste` | Identifier concatenation in macros |
| Time | `chrono` | Date/time handling |
| CLI | `clap` | Command-line argument parsing |
| Concurrency | `futures` | Async utilities (join, StreamExt) |
| Telegram | `teloxide` | Telegram bot (feature-gated) |
| Redis | `deadpool-redis` | Distributed locking (where needed) |

## CLAUDE.md Maintenance

**REQUIRED**: Update this file when making significant architecture changes:
- Document major new features
- Update environment variables when adding new ones
- Update crate structure when adding/removing crates
- Keep dependencies table current

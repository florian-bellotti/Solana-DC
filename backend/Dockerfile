# --- Build stage --------------------------------------------------------------
FROM rust:1.92-slim-bookworm AS builder

RUN apt-get update \
 && apt-get install -y --no-install-recommends pkg-config libssl-dev ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /build

COPY Cargo.toml Cargo.lock rustfmt.toml ./
COPY crates ./crates

RUN cargo build --release --bin validator-map-scanner --bin validator-map-api

# --- Runtime stage ------------------------------------------------------------
FROM debian:bookworm-slim AS runtime

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates sqlite3 tini \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --create-home --uid 10001 vmap

WORKDIR /app

COPY --from=builder /build/target/release/validator-map-scanner /usr/local/bin/validator-map-scanner
COPY --from=builder /build/target/release/validator-map-api     /usr/local/bin/validator-map-api
COPY profiles ./profiles

# Inside a container, 127.0.0.1 isolates the API from the docker network and
# breaks host port mapping. Rewrite the bind to 0.0.0.0 once at build time;
# the host's `ports:` mapping in docker-compose still controls reachability.
RUN sed -i 's|"bind": "127.0.0.1:8080"|"bind": "0.0.0.0:8080"|' /app/profiles/mainnet.json \
 && mkdir -p /app/data /app/cache && chown -R vmap:vmap /app

USER vmap

# `database_url` and the cache dir are relative paths in profiles/mainnet.json
# (`data/...` and `cache`). With WORKDIR=/app + the docker-compose volume
# mounts at /app/data and /app/cache, those resolve correctly without env
# overrides.
ENV APP_PROFILE=/app/profiles/mainnet.json \
    RUST_LOG=info,validator_map=info,sqlx=warn

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["validator-map-api"]

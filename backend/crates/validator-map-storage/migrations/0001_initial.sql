CREATE TABLE validators (
    pubkey            TEXT PRIMARY KEY,
    stake_lamports    INTEGER NOT NULL DEFAULT 0,
    delinquent        INTEGER NOT NULL DEFAULT 0,
    gossip_ip         TEXT,
    tpu_ip            TEXT,
    rpc_ip            TEXT,
    version           TEXT,
    location_json     TEXT,
    confidence_score  REAL,
    confidence_tier   TEXT,
    signals_json      TEXT,
    last_scanned_at   TEXT,
    last_seen_at      TEXT NOT NULL
);

CREATE INDEX idx_validators_stake ON validators(stake_lamports DESC);
CREATE INDEX idx_validators_tier  ON validators(confidence_tier);

CREATE TABLE scan_runs (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at        TEXT NOT NULL,
    finished_at       TEXT,
    status            TEXT NOT NULL,
    validators_count  INTEGER,
    error_count       INTEGER,
    error_message     TEXT
);

CREATE INDEX idx_scan_runs_started ON scan_runs(started_at DESC);

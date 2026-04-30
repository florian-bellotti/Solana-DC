use std::str::FromStr;

use chrono::{DateTime, Utc};
use sqlx::Row;
use validator_map_common::{Confidence, ConfidenceTier, Error, Location, Resolution, Result, Signal};

use crate::Database;

pub struct ValidatorRepo<'a> {
    db: &'a Database,
}

impl<'a> ValidatorRepo<'a> {
    pub fn new(db: &'a Database) -> Self {
        Self { db }
    }

    /// Insert or update a validator with the latest resolution.
    pub async fn upsert(&self, resolution: &Resolution) -> Result<()> {
        let location_json = serde_json::to_string(&resolution.location)?;
        let signals_json = serde_json::to_string(&resolution.signals)?;
        let now = resolution.resolved_at;

        let v = &resolution.validator;
        let gossip = v.gossip.map(|ip| ip.to_string());
        let tpu = v.tpu.map(|ip| ip.to_string());
        let rpc = v.rpc.map(|ip| ip.to_string());
        // SQLite has no u64; cast through i64. Stake well within i64 bounds.
        let stake = v.stake_lamports as i64;
        let delinquent = if v.delinquent { 1 } else { 0 };

        sqlx::query(
            r#"
            INSERT INTO validators (
                pubkey, stake_lamports, delinquent, gossip_ip, tpu_ip, rpc_ip, version,
                location_json, confidence_score, confidence_tier, signals_json,
                last_scanned_at, last_seen_at
            )
            VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?12)
            ON CONFLICT(pubkey) DO UPDATE SET
                stake_lamports   = excluded.stake_lamports,
                delinquent       = excluded.delinquent,
                gossip_ip        = excluded.gossip_ip,
                tpu_ip           = excluded.tpu_ip,
                rpc_ip           = excluded.rpc_ip,
                version          = excluded.version,
                location_json    = excluded.location_json,
                confidence_score = excluded.confidence_score,
                confidence_tier  = excluded.confidence_tier,
                signals_json     = excluded.signals_json,
                last_scanned_at  = excluded.last_scanned_at,
                last_seen_at     = excluded.last_seen_at
            "#,
        )
        .bind(&v.pubkey)
        .bind(stake)
        .bind(delinquent)
        .bind(gossip)
        .bind(tpu)
        .bind(rpc)
        .bind(&v.version)
        .bind(location_json)
        .bind(resolution.confidence.score as f64)
        .bind(resolution.confidence.tier.to_string())
        .bind(signals_json)
        .bind(now)
        .execute(self.db.pool())
        .await
        .map_err(|e| Error::Storage(format!("upsert validator: {e}")))?;

        Ok(())
    }

    /// Like `list` but selects `signals_json` so callers can inspect the
    /// audit trail. Used by the `disambiguate --verify-city` flow to filter
    /// on iptoasn vs GeoIP-country mismatch — that filter can't be done
    /// efficiently in SQL because signals are an array of mixed JSON shapes.
    pub async fn list_with_signals(&self, query: &ValidatorListQuery) -> Result<Vec<StoredValidator>> {
        let mut sql = String::from(
            "SELECT pubkey, stake_lamports, delinquent, gossip_ip, tpu_ip, rpc_ip, version,\
             location_json, confidence_score, confidence_tier, signals_json,\
             last_scanned_at, last_seen_at FROM validators WHERE 1=1",
        );
        push_where(&mut sql, query);
        sql.push_str(" ORDER BY stake_lamports DESC LIMIT ? OFFSET ?");

        let mut q = sqlx::query(&sql);
        q = bind_where(q, query);
        q = q.bind(query.limit as i64).bind(query.offset as i64);

        let rows = q.fetch_all(self.db.pool()).await.map_err(|e| Error::Storage(format!("list_with_signals: {e}")))?;
        rows.into_iter().map(StoredValidator::from_row).collect()
    }

    /// List validators, omitting `signals_json` from the SELECT — the audit
    /// trail can be heavy and is only useful for the single-validator endpoint.
    pub async fn list(&self, query: &ValidatorListQuery) -> Result<Vec<StoredValidator>> {
        let mut sql = String::from(
            "SELECT pubkey, stake_lamports, delinquent, gossip_ip, tpu_ip, rpc_ip, version,\
             location_json, confidence_score, confidence_tier, NULL AS signals_json,\
             last_scanned_at, last_seen_at FROM validators WHERE 1=1",
        );
        push_where(&mut sql, query);
        sql.push_str(" ORDER BY stake_lamports DESC LIMIT ? OFFSET ?");

        let mut q = sqlx::query(&sql);
        q = bind_where(q, query);
        q = q.bind(query.limit as i64).bind(query.offset as i64);

        let rows = q.fetch_all(self.db.pool()).await.map_err(|e| Error::Storage(format!("list validators: {e}")))?;
        rows.into_iter().map(StoredValidator::from_row).collect()
    }

    pub async fn count(&self, query: &ValidatorListQuery) -> Result<i64> {
        let mut sql = String::from("SELECT COUNT(*) AS c FROM validators WHERE 1=1");
        push_where(&mut sql, query);
        let mut q = sqlx::query(&sql);
        q = bind_where(q, query);
        let row = q.fetch_one(self.db.pool()).await.map_err(|e| Error::Storage(format!("count validators: {e}")))?;
        row.try_get::<i64, _>("c").map_err(|e| Error::Storage(format!("count validators: missing 'c' column: {e}")))
    }

    /// Distinct hosting providers (ASN org) with validator count and total
    /// staked SOL each. Surfaces concentration risk — Solana mainnet's top
    /// provider hosts a majority of stake, which the frontend visualises
    /// prominently. Sorted by total stake desc.
    ///
    /// ASN orgs are canonicalised before aggregation: a single corporate
    /// brand (e.g. Cherry Servers) routinely operates several distinct
    /// `*-AS` strings, and counting those as separate providers understates
    /// real concentration. See `canonicalize_provider`.
    pub async fn providers(&self) -> Result<Vec<ProviderStake>> {
        let rows = sqlx::query(
            r#"
            SELECT json_extract(location_json, '$.asn.org') AS provider,
                   COUNT(*) AS c,
                   SUM(stake_lamports) AS stake
            FROM validators
            WHERE delinquent = 0
              AND json_extract(location_json, '$.asn.org') IS NOT NULL
              AND json_extract(location_json, '$.asn.org') <> ''
            GROUP BY provider
            "#,
        )
        .fetch_all(self.db.pool())
        .await
        .map_err(|e| Error::Storage(format!("providers: {e}")))?;

        let mut by_canonical: std::collections::HashMap<String, ProviderStake> = std::collections::HashMap::new();
        for r in rows {
            let provider: Option<String> = r.try_get("provider").ok();
            let Some(provider) = provider else { continue };
            let count: i64 = match r.try_get("c") {
                Ok(c) => c,
                Err(_) => continue,
            };
            // SQLite SUM over a u64 column comes back as i64 — fine
            // since total mainnet stake (~10^17 lamports) fits.
            let stake: i64 = match r.try_get("stake") {
                Ok(s) => s,
                Err(_) => continue,
            };
            let canonical = canonicalize_provider(&provider);
            let entry = by_canonical.entry(canonical.clone()).or_insert(ProviderStake {
                provider: canonical,
                validators: 0,
                stake_lamports: 0,
            });
            entry.validators += count;
            entry.stake_lamports = entry.stake_lamports.saturating_add(stake.max(0) as u64);
        }

        let mut out: Vec<ProviderStake> = by_canonical.into_values().collect();
        out.sort_by(|a, b| b.stake_lamports.cmp(&a.stake_lamports));
        Ok(out)
    }

    /// Distinct countries with the count of validators in each. Sorted by count desc.
    /// Uses the JSON1 extension to read `country` straight out of `location_json`.
    pub async fn countries(&self) -> Result<Vec<CountryCount>> {
        let rows = sqlx::query(
            r#"
            SELECT json_extract(location_json, '$.country') AS country, COUNT(*) AS c
            FROM validators
            WHERE json_extract(location_json, '$.country') IS NOT NULL
              AND json_extract(location_json, '$.country') <> ''
            GROUP BY country
            ORDER BY c DESC
            "#,
        )
        .fetch_all(self.db.pool())
        .await
        .map_err(|e| Error::Storage(format!("countries: {e}")))?;

        Ok(rows
            .into_iter()
            .filter_map(|r| {
                let country: Option<String> = r.try_get("country").ok();
                let count: i64 = r.try_get("c").ok()?;
                country.map(|c| CountryCount { country: c, count })
            })
            .collect())
    }

    /// Removes any validator not touched since `cutoff` plus any row with a
    /// zero stake. Called after each scan completes to evict nodes that no
    /// longer belong in the active set.
    pub async fn delete_stale_since(&self, cutoff: chrono::DateTime<chrono::Utc>) -> Result<u64> {
        let result = sqlx::query("DELETE FROM validators WHERE last_scanned_at < ?1 OR stake_lamports = 0")
            .bind(cutoff)
            .execute(self.db.pool())
            .await
            .map_err(|e| Error::Storage(format!("delete_stale_since: {e}")))?;
        Ok(result.rows_affected())
    }

    pub async fn by_pubkey(&self, pubkey: &str) -> Result<Option<StoredValidator>> {
        let row = sqlx::query(
            r#"
            SELECT pubkey, stake_lamports, delinquent, gossip_ip, tpu_ip, rpc_ip, version,
                   location_json, confidence_score, confidence_tier, signals_json,
                   last_scanned_at, last_seen_at
            FROM validators WHERE pubkey = ?1
            "#,
        )
        .bind(pubkey)
        .fetch_optional(self.db.pool())
        .await
        .map_err(|e| Error::Storage(format!("by_pubkey: {e}")))?;

        row.map(StoredValidator::from_row).transpose()
    }
}

#[derive(Debug, Clone, Default)]
pub struct ValidatorListQuery {
    pub limit: u64,
    pub offset: u64,
    pub min_confidence: Option<f32>,
    pub tier: Option<ConfidenceTier>,
    pub country: Option<String>,
    pub city: Option<String>,
}

impl ValidatorListQuery {
    pub fn with_defaults() -> Self {
        Self {
            limit: 200,
            offset: 0,
            ..Default::default()
        }
    }
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct CountryCount {
    pub country: String,
    pub count: i64,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ProviderStake {
    pub provider: String,
    pub validators: i64,
    /// Lamports serialized as a string — see `Validator::stake_lamports`.
    #[serde(with = "validator_map_common::serde_helpers::u64_as_string")]
    pub stake_lamports: u64,
}

fn push_where(sql: &mut String, query: &ValidatorListQuery) {
    if query.min_confidence.is_some() {
        sql.push_str(" AND confidence_score >= ?");
    }
    if query.tier.is_some() {
        sql.push_str(" AND confidence_tier = ?");
    }
    if query.country.is_some() {
        sql.push_str(" AND json_extract(location_json, '$.country') = ?");
    }
    if query.city.is_some() {
        sql.push_str(" AND json_extract(location_json, '$.city') = ?");
    }
}

fn bind_where<'q>(
    mut q: sqlx::query::Query<'q, sqlx::Sqlite, sqlx::sqlite::SqliteArguments<'q>>,
    query: &'q ValidatorListQuery,
) -> sqlx::query::Query<'q, sqlx::Sqlite, sqlx::sqlite::SqliteArguments<'q>> {
    if let Some(c) = query.min_confidence {
        q = q.bind(c as f64);
    }
    if let Some(t) = query.tier {
        q = q.bind(t.to_string());
    }
    if let Some(c) = query.country.as_deref() {
        q = q.bind(c);
    }
    if let Some(c) = query.city.as_deref() {
        q = q.bind(c);
    }
    q
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct StoredValidator {
    pub pubkey: String,
    #[serde(with = "validator_map_common::serde_helpers::u64_as_string")]
    pub stake_lamports: u64,
    pub delinquent: bool,
    pub gossip_ip: Option<String>,
    pub tpu_ip: Option<String>,
    pub rpc_ip: Option<String>,
    pub version: Option<String>,
    pub location: Location,
    pub confidence: Confidence,
    pub signals: Vec<Signal>,
    pub last_scanned_at: Option<DateTime<Utc>>,
    pub last_seen_at: DateTime<Utc>,
}

impl StoredValidator {
    fn from_row(row: sqlx::sqlite::SqliteRow) -> Result<Self> {
        let pubkey: String = row.try_get("pubkey").map_err(map_err)?;
        let stake_lamports: i64 = row.try_get("stake_lamports").map_err(map_err)?;
        let delinquent: i64 = row.try_get("delinquent").map_err(map_err)?;
        let gossip_ip: Option<String> = row.try_get("gossip_ip").map_err(map_err)?;
        let tpu_ip: Option<String> = row.try_get("tpu_ip").map_err(map_err)?;
        let rpc_ip: Option<String> = row.try_get("rpc_ip").map_err(map_err)?;
        let version: Option<String> = row.try_get("version").map_err(map_err)?;
        let location_json: Option<String> = row.try_get("location_json").map_err(map_err)?;
        let confidence_score: Option<f64> = row.try_get("confidence_score").map_err(map_err)?;
        let confidence_tier: Option<String> = row.try_get("confidence_tier").map_err(map_err)?;
        let signals_json: Option<String> = row.try_get("signals_json").map_err(map_err)?;
        let last_scanned_at: Option<DateTime<Utc>> = row.try_get("last_scanned_at").map_err(map_err)?;
        let last_seen_at: DateTime<Utc> = row.try_get("last_seen_at").map_err(map_err)?;

        let location: Location = match location_json {
            Some(json) => serde_json::from_str(&json)?,
            None => Location {
                datacenter: None,
                city: None,
                country: None,
                asn: None,
                latitude: None,
                longitude: None,
                split_deployment: None,
            },
        };
        let signals: Vec<Signal> = match signals_json {
            Some(json) => serde_json::from_str(&json)?,
            None => Vec::new(),
        };
        let confidence = Confidence {
            score: confidence_score.unwrap_or(0.0) as f32,
            tier: confidence_tier.as_deref().and_then(|s| ConfidenceTier::from_str(s).ok()).unwrap_or(ConfidenceTier::Unknown),
        };

        Ok(Self {
            pubkey,
            stake_lamports: stake_lamports as u64,
            delinquent: delinquent != 0,
            gossip_ip,
            tpu_ip,
            rpc_ip,
            version,
            location,
            confidence,
            signals,
            last_scanned_at,
            last_seen_at,
        })
    }
}

fn map_err(e: sqlx::Error) -> Error {
    Error::Storage(format!("row decode: {e}"))
}

/// Map an ASN org string from the IP→ASN dataset to a stable, brand-level
/// provider name. Operators with several ASNs would otherwise be counted as
/// separate providers and the decentralization-view "providers to halt"
/// metric would understate concentration.
///
/// Conservative by design: only fold strings we are sure share an operator.
/// Unknown orgs pass through untouched.
pub fn canonicalize_provider(org: &str) -> String {
    let trimmed = org.trim();
    let upper = trimmed.to_ascii_uppercase();
    if upper.starts_with("CHERRYSERVERS") {
        return "Cherry Servers".to_string();
    }
    trimmed.to_string()
}

#[cfg(test)]
mod canonicalize_provider_tests {
    use super::canonicalize_provider;

    #[test]
    fn folds_all_cherry_servers_asn_variants() {
        for v in ["CHERRYSERVERS1-AS", "CHERRYSERVERS2-AS", "CHERRYSERVERS5-AS", "CHERRYSERVERS6-AS"] {
            assert_eq!(canonicalize_provider(v), "Cherry Servers");
        }
    }

    #[test]
    fn passes_unknown_org_through() {
        assert_eq!(canonicalize_provider("TERASWITCH"), "TERASWITCH");
        assert_eq!(canonicalize_provider("OVH"), "OVH");
    }

    #[test]
    fn trims_whitespace() {
        assert_eq!(canonicalize_provider("  AMAZON-02  "), "AMAZON-02");
    }
}

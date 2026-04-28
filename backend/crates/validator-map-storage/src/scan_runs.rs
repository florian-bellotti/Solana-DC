use std::str::FromStr;

use chrono::{DateTime, Utc};
use sqlx::Row;
use validator_map_common::{Error, Result, ScanRun, ScanStatus};

use crate::Database;

pub struct ScanRunRepo<'a> {
    db: &'a Database,
}

impl<'a> ScanRunRepo<'a> {
    pub fn new(db: &'a Database) -> Self {
        Self { db }
    }

    pub async fn start(&self) -> Result<i64> {
        let now = Utc::now();
        let result = sqlx::query("INSERT INTO scan_runs (started_at, status) VALUES (?1, 'running')")
            .bind(now)
            .execute(self.db.pool())
            .await
            .map_err(|e| Error::Storage(format!("scan_runs start: {e}")))?;
        Ok(result.last_insert_rowid())
    }

    pub async fn finish(&self, id: i64, status: ScanStatus, validators_count: i64, error_count: i64, error_message: Option<&str>) -> Result<()> {
        sqlx::query(
            r#"
            UPDATE scan_runs
            SET finished_at = ?1, status = ?2, validators_count = ?3, error_count = ?4, error_message = ?5
            WHERE id = ?6
            "#,
        )
        .bind(Utc::now())
        .bind(status.to_string())
        .bind(validators_count)
        .bind(error_count)
        .bind(error_message)
        .bind(id)
        .execute(self.db.pool())
        .await
        .map_err(|e| Error::Storage(format!("scan_runs finish: {e}")))?;
        Ok(())
    }

    pub async fn latest(&self) -> Result<Option<ScanRun>> {
        let row = sqlx::query(
            r#"
            SELECT id, started_at, finished_at, status, validators_count, error_count, error_message
            FROM scan_runs ORDER BY id DESC LIMIT 1
            "#,
        )
        .fetch_optional(self.db.pool())
        .await
        .map_err(|e| Error::Storage(format!("scan_runs latest: {e}")))?;

        let Some(row) = row else { return Ok(None) };
        let status_str: String = row.try_get("status").map_err(map_err)?;
        let status = ScanStatus::from_str(&status_str).map_err(|e| Error::Storage(e.to_string()))?;
        Ok(Some(ScanRun {
            id: row.try_get("id").map_err(map_err)?,
            started_at: row.try_get::<DateTime<Utc>, _>("started_at").map_err(map_err)?,
            finished_at: row.try_get::<Option<DateTime<Utc>>, _>("finished_at").map_err(map_err)?,
            status,
            validators_count: row.try_get("validators_count").map_err(map_err)?,
            error_count: row.try_get("error_count").map_err(map_err)?,
            error_message: row.try_get("error_message").map_err(map_err)?,
        }))
    }
}

fn map_err(e: sqlx::Error) -> Error {
    Error::Storage(format!("row decode: {e}"))
}

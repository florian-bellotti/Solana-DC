use chrono::{Duration, Utc};
use validator_map_common::{Confidence, ConfidenceTier, Location, Resolution, ScanStatus, Validator};
use validator_map_storage::{Database, ScanRunRepo, ValidatorListQuery, ValidatorRepo};

async fn temp_db() -> (Database, tempfile::TempDir) {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("validator-map.sqlite");
    let url = format!("sqlite:{}?mode=rwc", path.display());
    let db = Database::connect(&url).await.expect("connect");
    db.migrate().await.expect("migrate");
    (db, dir)
}

fn resolution(pubkey: &str, stake_lamports: u64, country: Option<&str>, city: Option<&str>) -> Resolution {
    Resolution {
        validator: Validator {
            pubkey: pubkey.into(),
            stake_lamports,
            delinquent: false,
            gossip: Some("1.2.3.4".parse().unwrap()),
            tpu: None,
            rpc: None,
            version: Some("3.0.0".into()),
        },
        location: Location {
            datacenter: None,
            city: city.map(Into::into),
            country: country.map(Into::into),
            asn: None,
            latitude: None,
            longitude: None,
            split_deployment: None,
        },
        confidence: Confidence {
            score: 0.55,
            tier: ConfidenceTier::City,
        },
        signals: Vec::new(),
        resolved_at: Utc::now(),
    }
}

#[tokio::test]
async fn should_round_trip_validator_when_upsert_then_list() {
    // Given
    let (db, _dir) = temp_db().await;
    let repo = ValidatorRepo::new(&db);
    repo.upsert(&resolution("AAA", 1_000_000_000, Some("FR"), Some("Paris"))).await.unwrap();

    // When
    let listed = repo
        .list(&ValidatorListQuery {
            limit: 10,
            offset: 0,
            ..Default::default()
        })
        .await
        .unwrap();

    // Then
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].pubkey, "AAA");
    assert_eq!(listed[0].stake_lamports, 1_000_000_000);
    assert_eq!(listed[0].location.city.as_deref(), Some("Paris"));
}

#[tokio::test]
async fn should_filter_when_country_param_set() {
    // Given
    let (db, _dir) = temp_db().await;
    let repo = ValidatorRepo::new(&db);
    repo.upsert(&resolution("FR1", 100, Some("FR"), Some("Paris"))).await.unwrap();
    repo.upsert(&resolution("DE1", 200, Some("DE"), Some("Berlin"))).await.unwrap();

    // When
    let q = ValidatorListQuery {
        limit: 10,
        offset: 0,
        country: Some("FR".into()),
        ..Default::default()
    };
    let listed = repo.list(&q).await.unwrap();
    let count = repo.count(&q).await.unwrap();

    // Then
    assert_eq!(count, 1);
    assert_eq!(listed[0].pubkey, "FR1");
}

#[tokio::test]
async fn should_aggregate_countries_when_multiple_validators() {
    // Given
    let (db, _dir) = temp_db().await;
    let repo = ValidatorRepo::new(&db);
    repo.upsert(&resolution("A", 1, Some("US"), None)).await.unwrap();
    repo.upsert(&resolution("B", 2, Some("US"), None)).await.unwrap();
    repo.upsert(&resolution("C", 3, Some("DE"), None)).await.unwrap();

    // When
    let countries = repo.countries().await.unwrap();

    // Then — sorted by count desc
    assert_eq!(countries.len(), 2);
    assert_eq!(countries[0].country, "US");
    assert_eq!(countries[0].count, 2);
    assert_eq!(countries[1].country, "DE");
}

#[tokio::test]
async fn should_evict_when_delete_stale_since_called() {
    // Given — two validators upserted at different times
    let (db, _dir) = temp_db().await;
    let repo = ValidatorRepo::new(&db);

    let mut old = resolution("OLD", 100, Some("FR"), None);
    old.resolved_at = Utc::now() - Duration::seconds(60);
    repo.upsert(&old).await.unwrap();

    repo.upsert(&resolution("FRESH", 200, Some("FR"), None)).await.unwrap();

    // When — cutoff between the two
    let cutoff = Utc::now() - Duration::seconds(30);
    let evicted = repo.delete_stale_since(cutoff).await.unwrap();

    // Then — only OLD removed
    assert_eq!(evicted, 1);
    let remaining = repo
        .list(&ValidatorListQuery {
            limit: 10,
            offset: 0,
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].pubkey, "FRESH");
}

#[tokio::test]
async fn should_evict_when_stake_drops_to_zero() {
    // Given — validator with zero stake should be removed by delete_stale_since
    let (db, _dir) = temp_db().await;
    let repo = ValidatorRepo::new(&db);
    repo.upsert(&resolution("ZERO", 0, Some("FR"), None)).await.unwrap();
    repo.upsert(&resolution("STAKED", 100, Some("FR"), None)).await.unwrap();

    // When — cutoff in the future, so only the stake=0 row qualifies
    let evicted = repo.delete_stale_since(Utc::now() - Duration::seconds(60)).await.unwrap();

    // Then
    assert_eq!(evicted, 1);
    let remaining = repo
        .list(&ValidatorListQuery {
            limit: 10,
            offset: 0,
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].pubkey, "STAKED");
}

#[tokio::test]
async fn should_record_scan_run_when_start_then_finish() {
    // Given
    let (db, _dir) = temp_db().await;
    let repo = ScanRunRepo::new(&db);

    // When
    let id = repo.start().await.unwrap();
    repo.finish(id, ScanStatus::Success, 42, 0, None).await.unwrap();

    // Then
    let latest = repo.latest().await.unwrap().expect("scan run present");
    assert_eq!(latest.id, id);
    assert_eq!(latest.status, ScanStatus::Success);
    assert_eq!(latest.validators_count, Some(42));
}

#[tokio::test]
async fn should_serialize_stake_as_string_in_json() {
    // Given — top-validator-sized stake (exceeds JS safe-integer range)
    let (db, _dir) = temp_db().await;
    let repo = ValidatorRepo::new(&db);
    let big = 15_237_403_753_639_879u64;
    repo.upsert(&resolution("BIG", big, Some("US"), None)).await.unwrap();

    // When
    let listed = repo
        .list(&ValidatorListQuery {
            limit: 1,
            offset: 0,
            ..Default::default()
        })
        .await
        .unwrap();
    let json = serde_json::to_string(&listed[0]).unwrap();

    // Then — value is quoted, preserving every digit
    assert!(json.contains("\"stake_lamports\":\"15237403753639879\""), "json: {json}");
    assert_eq!(listed[0].stake_lamports, big);
}

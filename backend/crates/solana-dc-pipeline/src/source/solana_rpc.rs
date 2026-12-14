use std::collections::HashMap;
use std::net::IpAddr;
use std::time::Duration;

use reqwest::header::HeaderMap;
use serde::{Deserialize, Serialize};
use solana_dc_common::{Error, Result, Validator};

use crate::http;

pub struct SolanaRpcSource {
    client: reqwest::Client,
    rpc_url: String,
}

impl SolanaRpcSource {
    pub fn new(rpc_url: String, timeout_seconds: u64) -> Result<Self> {
        let client = http::build_client(HeaderMap::new(), Some(Duration::from_secs(timeout_seconds)))?;
        Ok(Self { client, rpc_url })
    }

    /// Fetch the full validator set: cluster nodes + vote accounts merged
    /// so each `Validator` carries its current activated stake.
    pub async fn fetch_validators(&self) -> Result<Vec<Validator>> {
        let (nodes, votes) = futures::try_join!(self.fetch_cluster_nodes(), self.fetch_vote_accounts())?;

        // Map node_pubkey -> (stake, delinquent)
        let mut stake_by_node: HashMap<String, (u64, bool)> = HashMap::with_capacity(votes.current.len() + votes.delinquent.len());
        for va in votes.current {
            stake_by_node.insert(va.node_pubkey, (va.activated_stake, false));
        }
        for va in votes.delinquent {
            stake_by_node.insert(va.node_pubkey, (va.activated_stake, true));
        }

        // Drop non-staked gossip participants (RPC-only nodes, closed vote accounts, …).
        // They aren't real validators and shouldn't burn enrichment budget.
        Ok(nodes
            .into_iter()
            .filter_map(|n| {
                let (stake, delinquent) = stake_by_node.get(&n.pubkey).copied().unwrap_or((0, false));
                if stake == 0 {
                    return None;
                }
                Some(Validator {
                    pubkey: n.pubkey,
                    name: None,
                    stake_lamports: stake,
                    delinquent,
                    gossip: n.gossip.as_deref().and_then(parse_host_only),
                    // Mainnet retired the UDP TPU port: `tpu` is null on every
                    // node since the QUIC migration, `tpuQuic` is the live
                    // ingress. Keep `tpu` as first choice in case it comes back.
                    tpu: n.tpu.as_deref().or(n.tpu_quic.as_deref()).and_then(parse_host_only),
                    rpc: n.rpc.as_deref().and_then(parse_host_only),
                    version: n.version,
                })
            })
            .collect())
    }

    async fn fetch_cluster_nodes(&self) -> Result<Vec<ClusterNode>> {
        let body = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "getClusterNodes"
        });
        let resp: JsonRpcResponse<Vec<ClusterNode>> = self.post(body).await?;
        resp.into_result("getClusterNodes")
    }

    async fn fetch_vote_accounts(&self) -> Result<VoteAccounts> {
        let body = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "getVoteAccounts"
        });
        let resp: JsonRpcResponse<VoteAccounts> = self.post(body).await?;
        resp.into_result("getVoteAccounts")
    }

    async fn post<T: serde::de::DeserializeOwned>(&self, body: serde_json::Value) -> Result<JsonRpcResponse<T>> {
        let response = self
            .client
            .post(&self.rpc_url)
            .json(&body)
            .send()
            .await
            .map_err(|e| Error::Source(format!("rpc request: {e}")))?
            .error_for_status()
            .map_err(|e| Error::Source(format!("rpc status: {e}")))?
            .json::<JsonRpcResponse<T>>()
            .await
            .map_err(|e| Error::Source(format!("rpc decode: {e}")))?;
        Ok(response)
    }
}

#[derive(Debug, Deserialize)]
struct JsonRpcResponse<T> {
    result: Option<T>,
    error: Option<JsonRpcError>,
}

#[derive(Debug, Deserialize)]
struct JsonRpcError {
    code: i64,
    message: String,
}

impl<T> JsonRpcResponse<T> {
    fn into_result(self, method: &str) -> Result<T> {
        if let Some(err) = self.error {
            return Err(Error::Source(format!("{method} rpc error {}: {}", err.code, err.message)));
        }
        self.result.ok_or_else(|| Error::Source(format!("{method} empty result")))
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct ClusterNode {
    pubkey: String,
    gossip: Option<String>,
    tpu: Option<String>,
    #[serde(rename = "tpuQuic")]
    tpu_quic: Option<String>,
    rpc: Option<String>,
    version: Option<String>,
}

#[derive(Debug, Deserialize)]
struct VoteAccounts {
    current: Vec<VoteAccount>,
    delinquent: Vec<VoteAccount>,
}

#[derive(Debug, Deserialize)]
struct VoteAccount {
    #[serde(rename = "nodePubkey")]
    node_pubkey: String,
    #[serde(rename = "activatedStake")]
    activated_stake: u64,
}

fn parse_host_only(addr: &str) -> Option<IpAddr> {
    let host = addr.rsplit_once(':').map(|(h, _)| h).unwrap_or(addr);
    host.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    mod parse_host_only {
        use super::*;

        #[test]
        fn should_extract_ipv4_when_addr_has_port() {
            // Given
            let input = "1.2.3.4:8001";
            // When
            let result = parse_host_only(input);
            // Then
            assert_eq!(result, Some("1.2.3.4".parse().unwrap()));
        }

        #[test]
        fn should_extract_ipv4_when_no_port() {
            // Given
            let input = "1.2.3.4";
            // When
            let result = parse_host_only(input);
            // Then
            assert_eq!(result, Some("1.2.3.4".parse().unwrap()));
        }

        #[test]
        fn should_return_none_when_invalid() {
            // Given
            let input = "not_an_ip:1234";
            // When
            let result = parse_host_only(input);
            // Then
            assert!(result.is_none());
        }
    }
}

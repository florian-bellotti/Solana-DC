//! Serde adapters used across the project.

/// Serialize a `u64` as a JSON string. Required for stake values that exceed
/// JS's `Number.MAX_SAFE_INTEGER` (2^53 - 1) — top Solana validators carry
/// ~1.5 × 10^16 lamports, which loses 1–2 lamports of precision when parsed
/// by any JS-based consumer (the Next.js server in our case).
pub mod u64_as_string {
    use serde::de::{Error, Visitor};
    use serde::{Deserializer, Serializer};

    pub fn serialize<S: Serializer>(value: &u64, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(value)
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u64, D::Error> {
        struct V;
        impl Visitor<'_> for V {
            type Value = u64;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("u64 as string or number")
            }

            fn visit_str<E: Error>(self, s: &str) -> Result<u64, E> {
                s.parse().map_err(E::custom)
            }

            fn visit_u64<E: Error>(self, v: u64) -> Result<u64, E> {
                Ok(v)
            }

            fn visit_i64<E: Error>(self, v: i64) -> Result<u64, E> {
                u64::try_from(v).map_err(E::custom)
            }
        }
        deserializer.deserialize_any(V)
    }
}

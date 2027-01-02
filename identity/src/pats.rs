//! Personal access tokens (PATs): long-lived secrets that let a program such as
//! Claude Code act for a member, with limited scopes.

use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use crate::proto;

pub const SCOPES: [&str; 2] = ["tasks:read", "tasks:write"];

/// Makes the secret easy to recognise, for people and for secret scanners.
const PREFIX: &str = "forge_pat_";

/// One row of personal_access_tokens. Times are in seconds since 1970.
#[derive(sqlx::FromRow)]
struct Row {
    id: Uuid,
    name: String,
    scopes: Vec<String>,
    created_at: i64,
    expires_at: i64,
    last_used_at: Option<i64>,
}

const COLUMNS: &str = "id, name, scopes,
    extract(epoch FROM created_at)::bigint AS created_at,
    extract(epoch FROM expires_at)::bigint AS expires_at,
    extract(epoch FROM last_used_at)::bigint AS last_used_at";

impl From<Row> for proto::PersonalAccessToken {
    fn from(row: Row) -> Self {
        let time = |seconds| prost_types::Timestamp { seconds, nanos: 0 };
        Self {
            token_id: row.id.to_string(),
            name: row.name,
            scopes: row.scopes,
            created_at: Some(time(row.created_at)),
            expires_at: Some(time(row.expires_at)),
            last_used_at: row.last_used_at.map(time),
        }
    }
}

/// What a valid PAT stands for.
#[derive(sqlx::FromRow)]
pub struct Grant {
    pub member_id: Uuid,
    pub scopes: Vec<String>,
    pub seconds_left: i64,
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Passwords need slow argon2 because people choose guessable ones. A PAT is 32
/// random bytes, which nobody can guess, so a fast hash is enough.
fn hash(secret: &str) -> String {
    hex(&Sha256::digest(secret.as_bytes()))
}

/// Creates a PAT. The secret is returned once and never stored.
pub async fn create(
    pool: &PgPool,
    member_id: Uuid,
    name: &str,
    scopes: &[String],
    days: i32,
) -> Result<(String, proto::PersonalAccessToken), Box<dyn std::error::Error + Send + Sync>> {
    let mut random = [0u8; 32];
    getrandom::fill(&mut random)?;
    let secret = format!("{PREFIX}{}", hex(&random));

    let sql = format!(
        "INSERT INTO personal_access_tokens (id, member_id, name, token_hash, scopes, expires_at)
         VALUES ($1, $2, $3, $4, $5, now() + make_interval(days => $6))
         RETURNING {COLUMNS}"
    );
    let row: Row = sqlx::query_as(sqlx::AssertSqlSafe(sql))
        .bind(Uuid::new_v4())
        .bind(member_id)
        .bind(name)
        .bind(hash(&secret))
        .bind(scopes)
        .bind(days)
        .fetch_one(pool)
        .await?;
    Ok((secret, row.into()))
}

/// Lists a member's PATs that still work, newest first.
pub async fn list(
    pool: &PgPool,
    member_id: Uuid,
) -> Result<Vec<proto::PersonalAccessToken>, sqlx::Error> {
    let sql = format!(
        "SELECT {COLUMNS} FROM personal_access_tokens
         WHERE member_id = $1 AND revoked_at IS NULL AND expires_at > now()
         ORDER BY personal_access_tokens.created_at DESC"
    );
    let rows: Vec<Row> = sqlx::query_as(sqlx::AssertSqlSafe(sql))
        .bind(member_id)
        .fetch_all(pool)
        .await?;
    Ok(rows.into_iter().map(Into::into).collect())
}

/// Revokes a member's own PAT. Returns false if there is no such token.
pub async fn revoke(pool: &PgPool, member_id: Uuid, id: Uuid) -> Result<bool, sqlx::Error> {
    let result = sqlx::query(
        "UPDATE personal_access_tokens SET revoked_at = now()
         WHERE id = $1 AND member_id = $2 AND revoked_at IS NULL",
    )
    .bind(id)
    .bind(member_id)
    .execute(pool)
    .await?;
    Ok(result.rows_affected() == 1)
}

/// Gives a member exactly one PAT with this secret, for a program of our own.
pub async fn replace_all(
    transaction: &mut PgConnection,
    member_id: Uuid,
    name: &str,
    secret: &str,
    scope: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM personal_access_tokens WHERE member_id = $1")
        .bind(member_id)
        .execute(&mut *transaction)
        .await?;
    sqlx::query(
        "INSERT INTO personal_access_tokens (id, member_id, name, token_hash, scopes, expires_at)
         VALUES ($1, $2, $3, $4, ARRAY[$5], now() + interval '1 year')",
    )
    .bind(Uuid::new_v4())
    .bind(member_id)
    .bind(name)
    .bind(hash(secret))
    .bind(scope)
    .execute(transaction)
    .await?;
    Ok(())
}

/// Checks a secret and notes that it was used. None if it does not work (any more).
pub async fn redeem(pool: &PgPool, secret: &str) -> Result<Option<Grant>, sqlx::Error> {
    sqlx::query_as(
        "UPDATE personal_access_tokens p SET last_used_at = now()
         FROM members m
         WHERE p.token_hash = $1 AND p.revoked_at IS NULL AND p.expires_at > now()
           AND m.id = p.member_id AND m.status = 'active'
         RETURNING p.member_id, p.scopes,
                   extract(epoch FROM p.expires_at - now())::bigint AS seconds_left",
    )
    .bind(hash(secret))
    .fetch_optional(pool)
    .await
}

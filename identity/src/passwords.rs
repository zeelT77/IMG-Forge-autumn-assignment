//! Storing and checking passwords. Only argon2 hashes reach the database.

use std::error::Error;

use argon2::{
    Argon2,
    password_hash::{PasswordHasher, PasswordVerifier, phc::PasswordHash},
};
use sqlx::PgPool;
use tokio::task::spawn_blocking;
use uuid::Uuid;

/// Checked when an email is unknown, so that answer takes as long as a wrong
/// password and nobody can use the timing to find out which emails exist.
const UNUSED_HASH: &str = "$argon2id$v=19$m=19456,t=2,p=1$+7+gCxyDPY3BDN/dO1kJwg$Hmfst5et3frsiyoXFYfwKDs3OXlzCUJZnUIf1U2HsAE";

/// Saves a member's password, replacing any old one.
pub async fn set(pool: &PgPool, member_id: Uuid, password: &str) -> Result<(), Box<dyn Error>> {
    let password = password.to_string();
    // Hashing is slow on purpose, so it runs on a separate thread.
    let hash =
        spawn_blocking(move || Argon2::default().hash_password(password.as_bytes())).await??;

    sqlx::query(
        "INSERT INTO password_credentials (member_id, password_hash)
         VALUES ($1, $2)
         ON CONFLICT (member_id)
         DO UPDATE SET password_hash = excluded.password_hash, updated_at = now()",
    )
    .bind(member_id)
    .bind(hash.to_string())
    .execute(pool)
    .await?;
    Ok(())
}

/// Returns the member's ID if the email and password match an active member.
pub async fn check(
    pool: &PgPool,
    email: &str,
    password: &str,
) -> Result<Option<Uuid>, sqlx::Error> {
    let row: Option<(Uuid, String)> = sqlx::query_as(
        "SELECT m.id, p.password_hash
         FROM members m
         JOIN password_credentials p ON p.member_id = m.id
         WHERE m.email = $1 AND m.status = 'active'",
    )
    .bind(email.trim().to_lowercase())
    .fetch_optional(pool)
    .await?;

    let (member_id, hash) = match row {
        Some((id, hash)) => (Some(id), hash),
        None => (None, UNUSED_HASH.to_string()),
    };
    let matches = matches(password, hash).await;
    Ok(member_id.filter(|_| matches))
}

/// Is this the member's current password?
pub async fn is_current(
    pool: &PgPool,
    member_id: Uuid,
    password: &str,
) -> Result<bool, sqlx::Error> {
    let hash: Option<String> =
        sqlx::query_scalar("SELECT password_hash FROM password_credentials WHERE member_id = $1")
            .bind(member_id)
            .fetch_optional(pool)
            .await?;
    Ok(match hash {
        Some(hash) => matches(password, hash).await,
        None => false,
    })
}

async fn matches(password: &str, hash: String) -> bool {
    let password = password.to_string();
    spawn_blocking(move || {
        PasswordHash::new(&hash).is_ok_and(|hash| {
            Argon2::default()
                .verify_password(password.as_bytes(), &hash)
                .is_ok()
        })
    })
    .await
    .unwrap_or(false)
}

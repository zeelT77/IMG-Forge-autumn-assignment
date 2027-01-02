//! The bot member behind our AI agents.
//!
//! The agents log in like any other program, with a personal access token. But
//! nobody creates it on a settings page: it is AGENT_TOKEN in deploy/.env. An
//! admin can switch all agents off by deactivating this member.

use std::error::Error;

use sqlx::PgPool;
use uuid::{Uuid, uuid};

use crate::{events, members, pats};

pub const BOT_ID: Uuid = uuid!("00000000-0000-4000-9000-000000000001");
const BOT_NAME: &str = "Forge AI";
/// Much less than tasks:write. Tracker lets it read and comment, nothing else.
/// People cannot give this scope to their own tokens.
const SCOPE: &str = "agent";
const MIN_TOKEN_LENGTH: usize = 32;

/// Makes sure that the bot exists and that only this token works for it.
/// Runs at every start, so a new token in .env replaces the old one.
pub async fn prepare(pool: &PgPool, secret: &str) -> Result<(), Box<dyn Error>> {
    if secret.len() < MIN_TOKEN_LENGTH {
        return Err(format!("AGENT_TOKEN must have at least {MIN_TOKEN_LENGTH} characters").into());
    }
    let mut transaction = pool.begin().await?;
    let added = sqlx::query(
        "INSERT INTO members (id, kind, name, bio) VALUES ($1, 'bot', $2, $3)
         ON CONFLICT (id) DO NOTHING",
    )
    .bind(BOT_ID)
    .bind(BOT_NAME)
    .bind("I make suggestions. People decide.")
    .execute(&mut *transaction)
    .await?;
    if added.rows_affected() == 1
        && let Some(bot) = members::find(&mut *transaction, BOT_ID).await?
    {
        events::member_changed(&mut transaction, &bot, "").await?;
    }
    pats::replace_all(&mut transaction, BOT_ID, "AI agents", secret, SCOPE).await?;
    transaction.commit().await?;
    Ok(())
}

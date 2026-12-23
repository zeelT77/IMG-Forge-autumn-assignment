//! Connecting to the Identity database.

use std::{env, error::Error};

use sqlx::{
    PgPool,
    postgres::{PgConnectOptions, PgPoolOptions},
};

/// Where the database is and how to log in.
///
/// The password comes from IDENTITY_DB_PASSWORD. When running locally it is read
/// from deploy/.env, so it is written in only one place.
pub fn options() -> Result<PgConnectOptions, Box<dyn Error>> {
    let env_file = "../deploy/.env";
    if let Err(error) = dotenvy::from_path(env_file)
        && !error.not_found()
    {
        return Err(format!("cannot read {env_file}: {error}").into());
    }

    let host = env::var("IDENTITY_DB_HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
    let port = env::var("IDENTITY_DB_PORT").unwrap_or_else(|_| "5432".to_string());
    let password = env::var("IDENTITY_DB_PASSWORD")
        .map_err(|_| "IDENTITY_DB_PASSWORD is not set: run from identity/ and check deploy/.env")?;

    Ok(PgConnectOptions::new()
        .host(&host)
        .port(port.parse()?)
        .database("identity")
        .username("identity_svc")
        .password(&password))
}

/// Opens a pool of connections and creates any missing tables.
pub async fn connect(options: PgConnectOptions) -> Result<PgPool, sqlx::Error> {
    let pool = PgPoolOptions::new()
        .max_connections(5)
        .connect_with(options)
        .await?;
    sqlx::migrate!().run(&pool).await?;
    Ok(pool)
}

//! Adds the sample members from seed/dev.sql:  cargo run --example seed
//! Everyone gets the same password. For local development only.

use identity::{db, passwords};
use uuid::Uuid;

const PASSWORD: &str = "forge-dev";

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let pool = db::connect(db::options()?).await?;
    sqlx::raw_sql(include_str!("../seed/dev.sql"))
        .execute(&pool)
        .await?;

    let members: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT id, email FROM members WHERE email LIKE '%@example.com' ORDER BY email",
    )
    .fetch_all(&pool)
    .await?;
    for (id, email) in members {
        passwords::set(&pool, id, PASSWORD).await?;
        println!("{email}  password: {PASSWORD}");
    }
    println!("sample members are ready");
    Ok(())
}

//! Adds the sample members from seed/dev.sql:  cargo run --example seed

use identity::db;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let pool = db::connect(db::options()?).await?;
    sqlx::raw_sql(include_str!("../seed/dev.sql"))
        .execute(&pool)
        .await?;
    println!("sample members are ready");
    Ok(())
}

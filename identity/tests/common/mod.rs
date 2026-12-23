//! Tests run against the real Postgres (docker compose up -d first).
//! Each test gets its own empty schema, so your data is never touched.

use identity::{db, service::Identity, tokens::TokenSigner};
use sqlx::PgPool;
use uuid::Uuid;

pub struct TestDb {
    pub pool: PgPool,
    schema: String,
}

impl TestDb {
    /// A fresh schema with the tables and the sample members.
    pub async fn new() -> Self {
        let options = db::options().unwrap();
        let schema = format!("test_{}", Uuid::new_v4().simple());

        let admin = PgPool::connect_with(options.clone()).await.unwrap();
        sqlx::raw_sql(sqlx::AssertSqlSafe(format!("CREATE SCHEMA {schema}")))
            .execute(&admin)
            .await
            .unwrap();
        admin.close().await;

        let pool = db::connect(options.options([("search_path", &schema)]))
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../../seed/dev.sql"))
            .execute(&pool)
            .await
            .unwrap();
        Self { pool, schema }
    }

    pub fn identity(&self) -> Identity {
        Identity::new(self.pool.clone(), TokenSigner::temporary().unwrap())
    }

    pub async fn drop(self) {
        let sql = format!("DROP SCHEMA {} CASCADE", self.schema);
        sqlx::raw_sql(sqlx::AssertSqlSafe(sql))
            .execute(&self.pool)
            .await
            .unwrap();
    }
}

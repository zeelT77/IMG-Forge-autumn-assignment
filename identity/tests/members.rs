//! Tests against the real Postgres (docker compose up -d first).
//! Each test gets its own empty schema, so your data is never touched.

use identity::{
    db,
    proto::{
        BatchGetMembersRequest, GetMemberRequest, Member, MemberKind, MemberStatus,
        identity_service_server::IdentityService,
    },
    service::Identity,
};
use sqlx::PgPool;
use tonic::{Code, Request, Status};
use uuid::Uuid;

const ASHA: &str = "00000000-0000-4000-8000-000000000001";
const RAVI: &str = "00000000-0000-4000-8000-000000000002";
const NOBODY: &str = "00000000-0000-4000-8000-0000000000ff";

struct TestDb {
    pool: PgPool,
    schema: String,
}

impl TestDb {
    /// A fresh schema with the tables and the sample members.
    async fn new() -> Self {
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
        sqlx::raw_sql(include_str!("../seed/dev.sql"))
            .execute(&pool)
            .await
            .unwrap();
        Self { pool, schema }
    }

    async fn get(&self, id: &str) -> Result<Member, Status> {
        let request = Request::new(GetMemberRequest {
            member_id: id.to_string(),
        });
        let response = Identity::new(self.pool.clone()).get_member(request).await?;
        Ok(response.into_inner().member.expect("member is set"))
    }

    async fn drop(self) {
        let sql = format!("DROP SCHEMA {} CASCADE", self.schema);
        sqlx::raw_sql(sqlx::AssertSqlSafe(sql))
            .execute(&self.pool)
            .await
            .unwrap();
    }
}

#[tokio::test]
async fn returns_a_member_with_roles() {
    let db = TestDb::new().await;
    let asha = db.get(ASHA).await.unwrap();
    assert_eq!(asha.display_name, "Asha");
    assert_eq!(asha.version, 1);
    assert_eq!(asha.status(), MemberStatus::Active);
    assert_eq!(asha.kind(), MemberKind::Human);
    assert_eq!(asha.platform_roles, ["admin"]);
    assert!(db.get(RAVI).await.unwrap().platform_roles.is_empty());
    db.drop().await;
}

#[tokio::test]
async fn unknown_member_is_not_found() {
    let db = TestDb::new().await;
    assert_eq!(db.get(NOBODY).await.unwrap_err().code(), Code::NotFound);
    db.drop().await;
}

#[tokio::test]
async fn id_that_is_not_a_uuid_is_rejected() {
    let db = TestDb::new().await;
    for id in ["", "nobody"] {
        assert_eq!(db.get(id).await.unwrap_err().code(), Code::InvalidArgument);
    }
    db.drop().await;
}

#[tokio::test]
async fn batch_separates_found_and_missing() {
    let db = TestDb::new().await;
    let request = Request::new(BatchGetMembersRequest {
        member_ids: [ASHA, NOBODY, RAVI, "nobody"].map(String::from).to_vec(),
    });
    let response = Identity::new(db.pool.clone())
        .batch_get_members(request)
        .await
        .unwrap()
        .into_inner();
    let names: Vec<_> = response.members.iter().map(|m| &m.display_name).collect();
    assert_eq!(names, ["Asha", "Ravi"]);
    assert_eq!(response.not_found_ids, [NOBODY, "nobody"]);
    db.drop().await;
}

//! Reading members from the database.

use sqlx::PgPool;
use uuid::Uuid;

use crate::proto;

#[derive(sqlx::Type)]
#[sqlx(type_name = "member_status", rename_all = "lowercase")]
enum Status {
    Active,
    Deactivated,
    Graduated,
}

#[derive(sqlx::Type)]
#[sqlx(type_name = "member_kind", rename_all = "lowercase")]
enum Kind {
    Human,
    Bot,
}

/// One row of the query in `find_many`.
#[derive(sqlx::FromRow)]
struct MemberRow {
    id: Uuid,
    name: String,
    avatar_url: Option<String>,
    status: Status,
    version: i64,
    kind: Kind,
    platform_roles: Vec<String>,
}

/// Turns a database row into the Member that other services see.
impl From<MemberRow> for proto::Member {
    fn from(row: MemberRow) -> Self {
        let status = match row.status {
            Status::Active => proto::MemberStatus::Active,
            Status::Deactivated => proto::MemberStatus::Deactivated,
            Status::Graduated => proto::MemberStatus::Graduated,
        };
        let kind = match row.kind {
            Kind::Human => proto::MemberKind::Human,
            Kind::Bot => proto::MemberKind::Bot,
        };
        Self {
            member_id: row.id.to_string(),
            display_name: row.name,
            avatar_url: row.avatar_url,
            status: status.into(),
            version: row.version as u64,
            kind: kind.into(),
            platform_roles: row.platform_roles,
        }
    }
}

/// Finds one member, or None if the ID does not exist.
pub async fn find(pool: &PgPool, id: Uuid) -> Result<Option<proto::Member>, sqlx::Error> {
    Ok(find_many(pool, &[id]).await?.pop())
}

/// Finds many members with a single query. IDs that do not exist are left out.
pub async fn find_many(pool: &PgPool, ids: &[Uuid]) -> Result<Vec<proto::Member>, sqlx::Error> {
    let rows: Vec<MemberRow> = sqlx::query_as(
        "SELECT m.id, m.name, m.avatar_url, m.status, m.version, m.kind,
                ARRAY(
                    SELECT r.code
                    FROM member_roles mr
                    JOIN roles r ON r.id = mr.role_id
                    WHERE mr.member_id = m.id
                    ORDER BY r.code
                ) AS platform_roles
         FROM members m
         WHERE m.id = ANY($1)
         ORDER BY m.name, m.id",
    )
    .bind(ids)
    .fetch_all(pool)
    .await?;

    Ok(rows.into_iter().map(proto::Member::from).collect())
}

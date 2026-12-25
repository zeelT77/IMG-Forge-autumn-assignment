//! Reading and changing members.

use sqlx::{PgExecutor, PgPool};
use uuid::Uuid;

use crate::{events, proto};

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

/// One row of the queries below.
#[derive(sqlx::FromRow)]
struct MemberRow {
    id: Uuid,
    name: String,
    avatar_url: Option<String>,
    status: Status,
    version: i64,
    kind: Kind,
    platform_roles: Vec<String>,
    bio: String,
    github_username: String,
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
            bio: row.bio,
            github_username: row.github_username,
        }
    }
}

/// Everything that MemberRow needs. Each query adds its own WHERE.
const SELECT: &str = "SELECT m.id, m.name, m.avatar_url, m.status, m.version, m.kind,
            m.bio, m.github_username,
            ARRAY(
                SELECT r.code
                FROM member_roles mr
                JOIN roles r ON r.id = mr.role_id
                WHERE mr.member_id = m.id
                ORDER BY r.code
            ) AS platform_roles
     FROM members m";

/// Finds one member, or None if the ID does not exist.
pub async fn find(
    database: impl PgExecutor<'_>,
    id: Uuid,
) -> Result<Option<proto::Member>, sqlx::Error> {
    Ok(find_many(database, &[id]).await?.pop())
}

/// Finds many members with a single query. IDs that do not exist are left out.
pub async fn find_many(
    database: impl PgExecutor<'_>,
    ids: &[Uuid],
) -> Result<Vec<proto::Member>, sqlx::Error> {
    let sql = format!("{SELECT} WHERE m.id = ANY($1) ORDER BY m.name, m.id");
    let rows: Vec<MemberRow> = sqlx::query_as(sqlx::AssertSqlSafe(sql))
        .bind(ids)
        .fetch_all(database)
        .await?;
    Ok(rows.into_iter().map(proto::Member::from).collect())
}

/// Lists everyone.
pub async fn all(pool: &PgPool) -> Result<Vec<proto::Member>, sqlx::Error> {
    let sql = format!("{SELECT} ORDER BY lower(m.name), m.id");
    let rows: Vec<MemberRow> = sqlx::query_as(sqlx::AssertSqlSafe(sql))
        .fetch_all(pool)
        .await?;
    Ok(rows.into_iter().map(proto::Member::from).collect())
}

/// What to change about a member. None means: leave it as it is.
#[derive(Default)]
pub struct Changes {
    pub name: Option<String>,
    /// Some(None) removes the picture.
    pub avatar_url: Option<Option<String>>,
    pub status: Option<proto::MemberStatus>,
    pub bio: Option<String>,
    pub github_username: Option<String>,
}

/// Changes a member, and saves the event about it in the same transaction.
/// Returns None if the ID does not exist.
pub async fn change(
    pool: &PgPool,
    id: Uuid,
    changes: Changes,
    correlation_id: &str,
) -> Result<Option<proto::Member>, sqlx::Error> {
    let status = changes.status.map(|status| match status {
        proto::MemberStatus::Deactivated => Status::Deactivated,
        proto::MemberStatus::Graduated => Status::Graduated,
        _ => Status::Active,
    });

    let mut transaction = pool.begin().await?;
    sqlx::query(
        "UPDATE members
         SET name = COALESCE($2, name),
             avatar_url = CASE WHEN $3 THEN $4 ELSE avatar_url END,
             status = COALESCE($5, status),
             bio = COALESCE($6, bio),
             github_username = COALESCE($7, github_username),
             version = version + 1, updated_at = now()
         WHERE id = $1",
    )
    .bind(id)
    .bind(changes.name)
    .bind(changes.avatar_url.is_some())
    .bind(changes.avatar_url.flatten())
    .bind(status)
    .bind(changes.bio)
    .bind(changes.github_username)
    .execute(&mut *transaction)
    .await?;
    let member = find(&mut *transaction, id).await?;
    if let Some(member) = &member {
        events::member_changed(&mut transaction, member, correlation_id).await?;
    }
    transaction.commit().await?;
    Ok(member)
}

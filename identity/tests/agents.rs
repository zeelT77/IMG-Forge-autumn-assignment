//! The bot behind the AI agents.

mod common;

use common::TestDb;
use identity::{
    agents,
    proto::{
        CreatePersonalAccessTokenRequest, ExchangePersonalAccessTokenRequest, MemberKind,
        identity_service_server::IdentityService,
    },
};
use tonic::{Code, Request};

const FIRST: &str = "first-secret-with-more-than-32-characters";
const SECOND: &str = "second-secret-with-more-than-32-characters";

#[tokio::test]
async fn the_newest_token_works_for_the_bot() {
    let db = TestDb::new().await;
    assert!(agents::prepare(&db.pool, "too short").await.is_err());
    agents::prepare(&db.pool, FIRST).await.unwrap();
    agents::prepare(&db.pool, SECOND).await.unwrap(); // a restart with a new token

    let identity = db.identity();
    let exchange = |secret: &str| {
        identity.exchange_personal_access_token(Request::new(ExchangePersonalAccessTokenRequest {
            secret: secret.to_string(),
        }))
    };
    let error = exchange(FIRST).await.unwrap_err();
    assert_eq!(error.code(), Code::Unauthenticated);
    let response = exchange(SECOND).await.unwrap().into_inner();
    assert_eq!(response.scopes, ["agent"]);
    let session = response.session.unwrap();
    assert_eq!(session.member.unwrap().kind(), MemberKind::Bot);

    // The bot's token does nothing in Identity, such as making itself a better one.
    let mut request = Request::new(CreatePersonalAccessTokenRequest {
        name: "better".to_string(),
        scopes: vec!["tasks:write".to_string()],
        ..Default::default()
    });
    let header = format!("Bearer {}", session.access_token).parse().unwrap();
    request.metadata_mut().insert("authorization", header);
    let error = identity
        .create_personal_access_token(request)
        .await
        .unwrap_err();
    assert_eq!(error.code(), Code::PermissionDenied);

    // Other services hear about the new member once.
    let events: i64 = sqlx::query_scalar("SELECT count(*) FROM outbox_events")
        .fetch_one(&db.pool)
        .await
        .unwrap();
    assert_eq!(events, 1);
    db.drop().await;
}

mod common;

use common::TestDb;
use identity::{
    passwords,
    proto::{
        CreatePersonalAccessTokenRequest, ExchangePersonalAccessTokenRequest,
        ExchangePersonalAccessTokenResponse, GetSigningKeysRequest,
        ListPersonalAccessTokensRequest, LoginEmailRequest, RevokePersonalAccessTokenRequest,
        identity_service_server::IdentityService,
    },
    service::Identity,
    tokens,
};
use tonic::{Code, Request, Status};
use uuid::Uuid;

const RAVI: &str = "00000000-0000-4000-8000-000000000002";
const MEERA: &str = "00000000-0000-4000-8000-000000000003";

struct Test {
    db: TestDb,
    identity: Identity,
    ravi: String,
    meera: String,
}

async fn setup() -> Test {
    let db = TestDb::new().await;
    let identity = db.identity();
    let mut access_tokens = vec![];
    for (id, email) in [(RAVI, "ravi@example.com"), (MEERA, "meera@example.com")] {
        passwords::set(&db.pool, Uuid::parse_str(id).unwrap(), "password")
            .await
            .unwrap();
        let login = LoginEmailRequest {
            email: email.into(),
            password: "password".into(),
        };
        let response = identity.login_email(Request::new(login)).await.unwrap();
        access_tokens.push(response.into_inner().session.unwrap().access_token);
    }
    let meera = access_tokens.pop().unwrap();
    let ravi = access_tokens.pop().unwrap();
    Test {
        db,
        identity,
        ravi,
        meera,
    }
}

fn with_token<T>(message: T, access_token: &str) -> Request<T> {
    let mut request = Request::new(message);
    let value = format!("Bearer {access_token}").parse().unwrap();
    request.metadata_mut().insert("authorization", value);
    request
}

impl Test {
    async fn create(
        &self,
        access_token: &str,
        scopes: &[&str],
        days: u32,
    ) -> Result<(String, String), Status> {
        let message = CreatePersonalAccessTokenRequest {
            name: " Laptop ".into(),
            scopes: scopes.iter().map(|s| s.to_string()).collect(),
            expires_in_days: days,
        };
        let request = with_token(message, access_token);
        let created = self
            .identity
            .create_personal_access_token(request)
            .await?
            .into_inner();
        Ok((created.secret, created.token.unwrap().token_id))
    }

    async fn exchange(&self, secret: &str) -> Result<ExchangePersonalAccessTokenResponse, Status> {
        let request = Request::new(ExchangePersonalAccessTokenRequest {
            secret: secret.into(),
        });
        Ok(self
            .identity
            .exchange_personal_access_token(request)
            .await?
            .into_inner())
    }

    async fn list(&self, access_token: &str) -> Vec<identity::proto::PersonalAccessToken> {
        let request = with_token(ListPersonalAccessTokensRequest {}, access_token);
        self.identity
            .list_personal_access_tokens(request)
            .await
            .unwrap()
            .into_inner()
            .tokens
    }

    async fn revoke(&self, access_token: &str, id: &str) -> Result<(), Status> {
        let message = RevokePersonalAccessTokenRequest {
            token_id: id.into(),
        };
        self.identity
            .revoke_personal_access_token(with_token(message, access_token))
            .await?;
        Ok(())
    }
}

#[tokio::test]
async fn a_pat_becomes_a_short_scoped_token() {
    let test = setup().await;
    let (secret, _) = test.create(&test.ravi, &["tasks:read"], 0).await.unwrap();
    assert!(secret.starts_with("forge_pat_"));
    assert!(test.list(&test.ravi).await[0].last_used_at.is_none());

    let response = test.exchange(&secret).await.unwrap();
    assert_eq!(response.scopes, ["tasks:read"]);
    let keys = test
        .identity
        .get_signing_keys(Request::new(GetSigningKeysRequest {}))
        .await
        .unwrap();
    let key = &keys.into_inner().keys[0].public_key_pem;
    let claims = tokens::verify(&response.session.unwrap().access_token, key).unwrap();
    assert_eq!(claims.sub, RAVI);
    assert_eq!(claims.scopes.unwrap(), ["tasks:read"]);
    assert_eq!(claims.exp - claims.iat, 300);

    // A normal login has no scopes, which means everything the member may do.
    assert!(tokens::verify(&test.ravi, key).unwrap().scopes.is_none());

    let listed = test.list(&test.ravi).await;
    assert_eq!((listed.len(), listed[0].name.as_str()), (1, "Laptop"));
    assert!(listed[0].last_used_at.is_some());
    let days =
        (listed[0].expires_at.unwrap().seconds - listed[0].created_at.unwrap().seconds) / 86400;
    assert_eq!(days, 30);
    test.db.drop().await;
}

#[tokio::test]
async fn revoked_expired_and_wrong_pats_are_refused() {
    let test = setup().await;
    let (secret, id) = test.create(&test.ravi, &["tasks:read"], 1).await.unwrap();

    // Someone else can neither see nor revoke it.
    assert!(test.list(&test.meera).await.is_empty());
    assert_eq!(
        test.revoke(&test.meera, &id).await.unwrap_err().code(),
        Code::NotFound
    );
    assert!(test.exchange(&secret).await.is_ok());

    test.revoke(&test.ravi, &id).await.unwrap();
    assert_eq!(
        test.exchange(&secret).await.unwrap_err().code(),
        Code::Unauthenticated
    );
    assert!(test.list(&test.ravi).await.is_empty());

    let (expired, _) = test.create(&test.ravi, &["tasks:read"], 1).await.unwrap();
    sqlx::query("UPDATE personal_access_tokens SET expires_at = now() - interval '1 second'")
        .execute(&test.db.pool)
        .await
        .unwrap();
    for secret in [expired.as_str(), "forge_pat_wrong", ""] {
        assert_eq!(
            test.exchange(secret).await.unwrap_err().code(),
            Code::Unauthenticated
        );
    }
    test.db.drop().await;
}

#[tokio::test]
async fn pat_stops_when_the_member_is_deactivated() {
    let test = setup().await;
    let (secret, _) = test.create(&test.ravi, &["tasks:read"], 1).await.unwrap();
    sqlx::query("UPDATE members SET status = 'deactivated' WHERE email = 'ravi@example.com'")
        .execute(&test.db.pool)
        .await
        .unwrap();
    assert_eq!(
        test.exchange(&secret).await.unwrap_err().code(),
        Code::Unauthenticated
    );
    test.db.drop().await;
}

#[tokio::test]
async fn a_pat_cannot_create_more_pats() {
    let test = setup().await;
    let (secret, _) = test.create(&test.ravi, &["tasks:read"], 1).await.unwrap();
    let scoped = test
        .exchange(&secret)
        .await
        .unwrap()
        .session
        .unwrap()
        .access_token;
    let error = test.create(&scoped, &["tasks:write"], 1).await.unwrap_err();
    assert_eq!(error.code(), Code::PermissionDenied);
    assert_eq!(
        test.create("nonsense", &["tasks:read"], 1)
            .await
            .unwrap_err()
            .code(),
        Code::Unauthenticated
    );
    test.db.drop().await;
}

#[tokio::test]
async fn bad_requests_and_only_hashes_are_stored() {
    let test = setup().await;
    let no_scopes: &[&str] = &[];
    for (scopes, days) in [(no_scopes, 1), (&["admin"], 1), (&["tasks:read"], 91)] {
        let error = test.create(&test.ravi, scopes, days).await.unwrap_err();
        assert_eq!(error.code(), Code::InvalidArgument);
    }
    let (secret, _) = test.create(&test.ravi, &["tasks:read"], 1).await.unwrap();
    let row: String = sqlx::query_scalar("SELECT p::text FROM personal_access_tokens p")
        .fetch_one(&test.db.pool)
        .await
        .unwrap();
    assert!(!row.contains(secret.strip_prefix("forge_pat_").unwrap()));
    test.db.drop().await;
}

mod common;

use common::TestDb;
use identity::{
    passwords,
    proto::{
        GetSigningKeysRequest, LoginEmailRequest, Session, identity_service_server::IdentityService,
    },
    service::Identity,
    tokens::{self, TokenSigner},
};
use tonic::{Code, Request, Status};
use uuid::Uuid;

const ASHA: &str = "00000000-0000-4000-8000-000000000001";

/// A database where Asha's password is "correct-password".
async fn db_with_password() -> TestDb {
    let db = TestDb::new().await;
    passwords::set(&db.pool, Uuid::parse_str(ASHA).unwrap(), "correct-password")
        .await
        .unwrap();
    db
}

async fn login(identity: &Identity, email: &str, password: &str) -> Result<Session, Status> {
    let request = Request::new(LoginEmailRequest {
        email: email.to_string(),
        password: password.to_string(),
    });
    let response = identity.login_email(request).await?;
    Ok(response.into_inner().session.expect("session is set"))
}

async fn public_key(identity: &Identity) -> String {
    let response = identity
        .get_signing_keys(Request::new(GetSigningKeysRequest {}))
        .await
        .unwrap();
    response.into_inner().keys[0].public_key_pem.clone()
}

#[tokio::test]
async fn correct_password_gives_a_token_others_can_check() {
    let db = db_with_password().await;
    let identity = db.identity();
    let session = login(&identity, " Asha@Example.com ", "correct-password")
        .await
        .unwrap();

    let claims = tokens::verify(&session.access_token, &public_key(&identity).await).unwrap();
    assert_eq!(claims.sub, ASHA);
    assert_eq!(claims.kind, "human");
    assert_eq!(claims.roles, ["admin"]);
    assert_eq!(claims.exp - claims.iat, 3600);
    let expires_at = session.access_token_expires_at.unwrap().seconds;
    assert_eq!(expires_at as u64, claims.exp);
    db.drop().await;
}

#[tokio::test]
async fn wrong_password_and_unknown_email_look_the_same() {
    let db = db_with_password().await;
    let identity = db.identity();
    for (email, password) in [
        ("asha@example.com", "wrong"),
        ("asha@example.com", ""),
        ("nobody@example.com", "correct-password"),
        // Ravi exists but has no password.
        ("ravi@example.com", "correct-password"),
    ] {
        let error = login(&identity, email, password).await.unwrap_err();
        assert_eq!(error.code(), Code::Unauthenticated);
        assert_eq!(error.message(), "wrong email or password");
    }
    db.drop().await;
}

#[tokio::test]
async fn deactivated_member_cannot_log_in() {
    let db = db_with_password().await;
    sqlx::query("UPDATE members SET status = 'deactivated' WHERE email = 'asha@example.com'")
        .execute(&db.pool)
        .await
        .unwrap();
    let error = login(&db.identity(), "asha@example.com", "correct-password")
        .await
        .unwrap_err();
    assert_eq!(error.code(), Code::Unauthenticated);
    db.drop().await;
}

#[tokio::test]
async fn password_is_stored_only_as_a_hash() {
    let db = db_with_password().await;
    let hash: String = sqlx::query_scalar("SELECT password_hash FROM password_credentials")
        .fetch_one(&db.pool)
        .await
        .unwrap();
    assert!(hash.starts_with("$argon2id$"));
    assert!(!hash.contains("correct-password"));
    db.drop().await;
}

#[tokio::test]
async fn changed_or_foreign_tokens_are_rejected() {
    let db = db_with_password().await;
    let identity = db.identity();
    let key = public_key(&identity).await;
    let token = login(&identity, "asha@example.com", "correct-password")
        .await
        .unwrap()
        .access_token;

    // Change one letter in the middle part, where the roles are.
    let middle = token.find('.').unwrap() + 10;
    let letter = if &token[middle..=middle] == "A" {
        "B"
    } else {
        "A"
    };
    let mut changed = token.clone();
    changed.replace_range(middle..=middle, letter);
    assert!(tokens::verify(&changed, &key).is_err());

    // A token signed by someone else's key.
    let other = TokenSigner::temporary()
        .unwrap()
        .public_key()
        .public_key_pem;
    assert!(tokens::verify(&token, &other).is_err());
    db.drop().await;
}

#[test]
fn signing_key_is_created_once_and_reused() {
    let path = std::env::temp_dir().join(format!("forge-key-{}.pem", Uuid::new_v4()));
    let path = path.to_str().unwrap();
    let first = TokenSigner::load_or_create(path).unwrap().public_key();
    let second = TokenSigner::load_or_create(path).unwrap().public_key();
    std::fs::remove_file(path).unwrap();
    assert_eq!(first, second);
}

mod common;

use common::TestDb;
use identity::{
    passwords,
    proto::{
        ChangePasswordRequest, EventEnvelope, ListMembersRequest, LoginEmailRequest, Member,
        MemberChanged, MemberStatus, SetMemberStatusRequest, UpdateProfileRequest,
        identity_service_server::IdentityService,
    },
    service::Identity,
};
use prost::Message;
use tonic::{Code, Request, Status};
use uuid::Uuid;

const ASHA: &str = "00000000-0000-4000-8000-000000000001"; // admin
const RAVI: &str = "00000000-0000-4000-8000-000000000002";

struct Test {
    db: TestDb,
    identity: Identity,
    asha: String,
    ravi: String,
}

async fn login(identity: &Identity, email: &str, password: &str) -> Result<String, Status> {
    let request = Request::new(LoginEmailRequest {
        email: email.into(),
        password: password.into(),
    });
    let response = identity.login_email(request).await?;
    Ok(response.into_inner().session.unwrap().access_token)
}

async fn setup() -> Test {
    let db = TestDb::new().await;
    let identity = db.identity();
    for id in [ASHA, RAVI] {
        passwords::set(&db.pool, Uuid::parse_str(id).unwrap(), "password")
            .await
            .unwrap();
    }
    Test {
        asha: login(&identity, "asha@example.com", "password")
            .await
            .unwrap(),
        ravi: login(&identity, "ravi@example.com", "password")
            .await
            .unwrap(),
        db,
        identity,
    }
}

fn with_token<T>(message: T, access_token: &str) -> Request<T> {
    let mut request = Request::new(message);
    let value = format!("Bearer {access_token}").parse().unwrap();
    request.metadata_mut().insert("authorization", value);
    request
        .metadata_mut()
        .insert("x-correlation-id", "click-1".parse().unwrap());
    request
}

impl Test {
    async fn update(&self, name: Option<&str>, avatar: Option<&str>) -> Result<Member, Status> {
        let request = UpdateProfileRequest {
            display_name: name.map(String::from),
            avatar_url: avatar.map(String::from),
            ..Default::default()
        };
        let response = self
            .identity
            .update_profile(with_token(request, &self.ravi))
            .await?;
        Ok(response.into_inner().member.unwrap())
    }

    async fn set_status(&self, token: &str, id: &str, status: MemberStatus) -> Result<(), Status> {
        let request = SetMemberStatusRequest {
            member_id: id.into(),
            status: status.into(),
        };
        self.identity
            .set_member_status(with_token(request, token))
            .await?;
        Ok(())
    }

    /// The events that wait for RabbitMQ, oldest first.
    async fn events(&self) -> Vec<(EventEnvelope, Member)> {
        let messages: Vec<Vec<u8>> =
            sqlx::query_scalar("SELECT message FROM outbox_events ORDER BY position")
                .fetch_all(&self.db.pool)
                .await
                .unwrap();
        messages
            .iter()
            .map(|bytes| {
                let envelope = EventEnvelope::decode(bytes.as_slice()).unwrap();
                let payload = envelope.payload.clone().unwrap();
                let changed = MemberChanged::decode(payload.value.as_slice()).unwrap();
                (envelope, changed.member.unwrap())
            })
            .collect()
    }
}

#[tokio::test]
async fn a_new_name_is_saved_together_with_its_event() {
    let test = setup().await;
    let photo = "https://example.com/ravi.png";
    let member = test.update(Some("  Ravi Kumar "), None).await.unwrap();
    assert_eq!(
        (member.display_name.as_str(), member.version),
        ("Ravi Kumar", 2)
    );
    let member = test.update(None, Some(photo)).await.unwrap();
    assert_eq!(member.display_name, "Ravi Kumar");
    assert_eq!(member.avatar_url.as_deref(), Some(photo));
    let member = test.update(None, Some("")).await.unwrap();
    assert_eq!(member.avatar_url, None);

    let events = test.events().await;
    assert_eq!(events.len(), 3);
    let (envelope, member) = &events[0];
    assert_eq!(envelope.r#type, "member.updated");
    assert_eq!(envelope.correlation_id, "click-1");
    assert_eq!(
        (member.member_id.as_str(), member.display_name.as_str()),
        (RAVI, "Ravi Kumar")
    );
    assert_eq!(events[2].1.version, 4);
    test.db.drop().await;
}

#[tokio::test]
async fn bad_names_and_pictures_change_nothing() {
    let test = setup().await;
    let long = "x".repeat(61);
    for (name, avatar) in [
        (Some(" "), None),
        (Some(long.as_str()), None),
        (None, Some("http://example.com/a.png")),
        (None, Some("javascript:alert(1)")),
        (Some("Fine"), Some("https://a b")),
    ] {
        let error = test.update(name, avatar).await.unwrap_err();
        assert_eq!(error.code(), Code::InvalidArgument);
    }
    assert!(test.events().await.is_empty());
    test.db.drop().await;
}

#[tokio::test]
async fn bio_and_github_name() {
    let test = setup().await;
    let update = |bio: Option<&str>, github: Option<&str>| {
        let request = UpdateProfileRequest {
            bio: bio.map(String::from),
            github_username: github.map(String::from),
            ..Default::default()
        };
        test.identity
            .update_profile(with_token(request, &test.ravi))
    };
    let saved = update(Some(" Likes Rust "), Some("@ravi-k")).await.unwrap();
    let member = saved.into_inner().member.unwrap();
    assert_eq!(
        (member.bio.as_str(), member.github_username.as_str()),
        ("Likes Rust", "ravi-k")
    );
    assert_eq!(member.display_name, "Ravi");

    // What is not sent stays, and an empty text removes.
    let member = update(None, Some("")).await.unwrap().into_inner().member;
    let member = member.unwrap();
    assert_eq!(
        (member.bio.as_str(), member.github_username.as_str()),
        ("Likes Rust", "")
    );

    let long = "अ".repeat(161);
    let too_long_name = "a".repeat(40);
    for (bio, github) in [
        (Some(long.as_str()), None),
        (None, Some("ravi k")),
        (None, Some("-ravi")),
        (None, Some("ravi--k")),
        (None, Some("ravi/../admin")),
        (None, Some(too_long_name.as_str())),
    ] {
        let error = update(bio, github).await.unwrap_err();
        assert_eq!(error.code(), Code::InvalidArgument);
    }
    assert!(update(Some(&"अ".repeat(160)), None).await.is_ok());
    test.db.drop().await;
}

#[tokio::test]
async fn changing_the_password_needs_the_current_one() {
    let test = setup().await;
    let change = |current: &str, new: &str| {
        let request = ChangePasswordRequest {
            current_password: current.into(),
            new_password: new.into(),
        };
        test.identity
            .change_password(with_token(request, &test.ravi))
    };
    let error = change("wrong", "long enough").await.unwrap_err();
    assert_eq!(error.code(), Code::PermissionDenied);
    let error = change("password", "short").await.unwrap_err();
    assert_eq!(error.code(), Code::InvalidArgument);
    change("password", "long enough").await.unwrap();

    let email = "ravi@example.com";
    assert!(login(&test.identity, email, "password").await.is_err());
    assert!(login(&test.identity, email, "long enough").await.is_ok());
    test.db.drop().await;
}

#[tokio::test]
async fn admins_can_deactivate_others() {
    let test = setup().await;
    let graduated = MemberStatus::Graduated;
    let error = test
        .set_status(&test.ravi, ASHA, graduated)
        .await
        .unwrap_err();
    assert_eq!(error.code(), Code::PermissionDenied);
    let error = test
        .set_status(&test.asha, ASHA, graduated)
        .await
        .unwrap_err();
    assert_eq!(error.code(), Code::FailedPrecondition);
    let error = test
        .set_status(&test.asha, RAVI, MemberStatus::Unspecified)
        .await
        .unwrap_err();
    assert_eq!(error.code(), Code::InvalidArgument);

    test.set_status(&test.asha, RAVI, graduated).await.unwrap();
    assert!(
        login(&test.identity, "ravi@example.com", "password")
            .await
            .is_err()
    );
    let events = test.events().await;
    assert_eq!(events[0].0.r#type, "member.deactivated");
    assert_eq!(events[0].1.status(), graduated);
    test.db.drop().await;
}

#[tokio::test]
async fn the_member_list_needs_a_login() {
    let test = setup().await;
    let request = with_token(ListMembersRequest {}, &test.ravi);
    let members = test.identity.list_members(request).await.unwrap();
    let names: Vec<String> = members
        .into_inner()
        .members
        .into_iter()
        .map(|member| member.display_name)
        .collect();
    assert_eq!(names, ["Asha", "Isha", "Kabir", "Meera", "Ravi"]);
    let error = test
        .identity
        .list_members(Request::new(ListMembersRequest {}))
        .await
        .unwrap_err();
    assert_eq!(error.code(), Code::Unauthenticated);
    test.db.drop().await;
}

mod common;

use common::TestDb;
use identity::proto::{
    BatchGetMembersRequest, GetMemberRequest, Member, MemberKind, MemberStatus,
    identity_service_server::IdentityService,
};
use tonic::{Code, Request, Status};

const ASHA: &str = "00000000-0000-4000-8000-000000000001";
const RAVI: &str = "00000000-0000-4000-8000-000000000002";
const NOBODY: &str = "00000000-0000-4000-8000-0000000000ff";

async fn get(db: &TestDb, id: &str) -> Result<Member, Status> {
    let request = Request::new(GetMemberRequest {
        member_id: id.to_string(),
    });
    let response = db.identity().get_member(request).await?;
    Ok(response.into_inner().member.expect("member is set"))
}

#[tokio::test]
async fn returns_a_member_with_roles() {
    let db = TestDb::new().await;
    let asha = get(&db, ASHA).await.unwrap();
    assert_eq!(asha.display_name, "Asha");
    assert_eq!(asha.version, 1);
    assert_eq!(asha.status(), MemberStatus::Active);
    assert_eq!(asha.kind(), MemberKind::Human);
    assert_eq!(asha.platform_roles, ["admin"]);
    assert!(get(&db, RAVI).await.unwrap().platform_roles.is_empty());
    db.drop().await;
}

#[tokio::test]
async fn unknown_member_is_not_found() {
    let db = TestDb::new().await;
    assert_eq!(get(&db, NOBODY).await.unwrap_err().code(), Code::NotFound);
    db.drop().await;
}

#[tokio::test]
async fn id_that_is_not_a_uuid_is_rejected() {
    let db = TestDb::new().await;
    for id in ["", "nobody"] {
        assert_eq!(
            get(&db, id).await.unwrap_err().code(),
            Code::InvalidArgument
        );
    }
    db.drop().await;
}

#[tokio::test]
async fn batch_separates_found_and_missing() {
    let db = TestDb::new().await;
    let request = Request::new(BatchGetMembersRequest {
        member_ids: [ASHA, NOBODY, RAVI, "nobody"].map(String::from).to_vec(),
    });
    let response = db
        .identity()
        .batch_get_members(request)
        .await
        .unwrap()
        .into_inner();
    let names: Vec<_> = response.members.iter().map(|m| &m.display_name).collect();
    assert_eq!(names, ["Asha", "Ravi"]);
    assert_eq!(response.not_found_ids, [NOBODY, "nobody"]);
    db.drop().await;
}

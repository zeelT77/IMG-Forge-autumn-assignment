//! The gRPC side of Identity: one function per rpc in identity_service.proto.

use tonic::{Request, Response, Status};

use crate::proto::{
    BatchGetMembersRequest, BatchGetMembersResponse, GetMemberRequest, GetMemberResponse,
    GetSigningKeysRequest, GetSigningKeysResponse, Member, MemberKind, MemberStatus,
    identity_service_server::IdentityService,
};

/// Fake members until the `members` table exists (next step).
pub struct Identity {
    members: Vec<Member>,
}

impl Identity {
    pub fn with_fake_data() -> Self {
        Self {
            members: vec![
                fake_member("00000000-0000-4000-8000-000000000001", "Asha", &["admin"]),
                fake_member("00000000-0000-4000-8000-000000000002", "Ravi", &[]),
                fake_member("00000000-0000-4000-8000-000000000003", "Meera", &[]),
            ],
        }
    }

    fn find(&self, member_id: &str) -> Option<Member> {
        self.members
            .iter()
            .find(|member| member.member_id == member_id)
            .cloned()
    }
}

fn fake_member(id: &str, name: &str, platform_roles: &[&str]) -> Member {
    Member {
        member_id: id.to_string(),
        display_name: name.to_string(),
        avatar_url: None,
        status: MemberStatus::Active.into(),
        version: 1,
        kind: MemberKind::Human.into(),
        platform_roles: platform_roles.iter().map(|r| r.to_string()).collect(),
    }
}

#[tonic::async_trait]
impl IdentityService for Identity {
    async fn get_member(
        &self,
        request: Request<GetMemberRequest>,
    ) -> Result<Response<GetMemberResponse>, Status> {
        let member_id = request.into_inner().member_id;
        if member_id.is_empty() {
            return Err(Status::invalid_argument("member_id is required"));
        }

        match self.find(&member_id) {
            Some(member) => Ok(Response::new(GetMemberResponse {
                member: Some(member),
            })),
            None => Err(Status::not_found(format!("no member with id {member_id}"))),
        }
    }

    async fn batch_get_members(
        &self,
        request: Request<BatchGetMembersRequest>,
    ) -> Result<Response<BatchGetMembersResponse>, Status> {
        let mut response = BatchGetMembersResponse::default();
        for member_id in request.into_inner().member_ids {
            match self.find(&member_id) {
                Some(member) => response.members.push(member),
                None => response.not_found_ids.push(member_id),
            }
        }
        Ok(Response::new(response))
    }

    async fn get_signing_keys(
        &self,
        _request: Request<GetSigningKeysRequest>,
    ) -> Result<Response<GetSigningKeysResponse>, Status> {
        Err(Status::unimplemented("added together with login tokens"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tonic::Code;

    const ASHA: &str = "00000000-0000-4000-8000-000000000001";

    async fn get(id: &str) -> Result<Member, Status> {
        let request = Request::new(GetMemberRequest {
            member_id: id.to_string(),
        });
        let response = Identity::with_fake_data().get_member(request).await?;
        Ok(response.into_inner().member.expect("member is set"))
    }

    #[tokio::test]
    async fn returns_a_known_member() {
        assert_eq!(get(ASHA).await.unwrap().display_name, "Asha");
    }

    #[tokio::test]
    async fn unknown_member_is_not_found() {
        assert_eq!(get("nobody").await.unwrap_err().code(), Code::NotFound);
    }

    #[tokio::test]
    async fn empty_id_is_rejected() {
        assert_eq!(get("").await.unwrap_err().code(), Code::InvalidArgument);
    }

    #[tokio::test]
    async fn batch_separates_found_and_missing() {
        let request = Request::new(BatchGetMembersRequest {
            member_ids: vec![ASHA.to_string(), "nobody".to_string()],
        });
        let response = Identity::with_fake_data()
            .batch_get_members(request)
            .await
            .unwrap()
            .into_inner();
        assert_eq!(response.members.len(), 1);
        assert_eq!(response.not_found_ids, ["nobody"]);
    }
}

//! The gRPC side of Identity: one function per rpc in identity_service.proto.

use std::collections::HashSet;

use sqlx::PgPool;
use tonic::{Request, Response, Status};
use uuid::Uuid;

use crate::{
    members,
    proto::{
        BatchGetMembersRequest, BatchGetMembersResponse, GetMemberRequest, GetMemberResponse,
        GetSigningKeysRequest, GetSigningKeysResponse, identity_service_server::IdentityService,
    },
};

pub struct Identity {
    pool: PgPool,
}

impl Identity {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

/// Logs the real database error, but tells the caller only that something failed.
fn database_error(error: sqlx::Error) -> Status {
    tracing::error!("database error: {error}");
    Status::internal("database error")
}

#[tonic::async_trait]
impl IdentityService for Identity {
    async fn get_member(
        &self,
        request: Request<GetMemberRequest>,
    ) -> Result<Response<GetMemberResponse>, Status> {
        let member_id = request.into_inner().member_id;
        let id = Uuid::parse_str(&member_id)
            .map_err(|_| Status::invalid_argument("member_id must be a UUID"))?;

        match members::find(&self.pool, id).await {
            Ok(Some(member)) => Ok(Response::new(GetMemberResponse {
                member: Some(member),
            })),
            Ok(None) => Err(Status::not_found(format!("no member with id {member_id}"))),
            Err(error) => Err(database_error(error)),
        }
    }

    async fn batch_get_members(
        &self,
        request: Request<BatchGetMembersRequest>,
    ) -> Result<Response<BatchGetMembersResponse>, Status> {
        let requested = request.into_inner().member_ids;
        // Text that is not a UUID cannot match a member, so it ends up in not_found_ids.
        let ids: Vec<Uuid> = requested
            .iter()
            .filter_map(|id| Uuid::parse_str(id).ok())
            .collect();

        let members = members::find_many(&self.pool, &ids)
            .await
            .map_err(database_error)?;

        let found: HashSet<Uuid> = members
            .iter()
            .filter_map(|member| Uuid::parse_str(&member.member_id).ok())
            .collect();
        let not_found_ids = requested
            .into_iter()
            .filter(|id| !Uuid::parse_str(id).is_ok_and(|id| found.contains(&id)))
            .collect();

        Ok(Response::new(BatchGetMembersResponse {
            members,
            not_found_ids,
        }))
    }

    async fn get_signing_keys(
        &self,
        _request: Request<GetSigningKeysRequest>,
    ) -> Result<Response<GetSigningKeysResponse>, Status> {
        Err(Status::unimplemented("added together with login tokens"))
    }
}

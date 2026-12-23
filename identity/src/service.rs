//! The gRPC side of Identity: one function per rpc in identity_service.proto.

use std::collections::HashSet;

use sqlx::PgPool;
use tonic::{Request, Response, Status};
use uuid::Uuid;

use crate::{
    members, passwords,
    proto::{
        BatchGetMembersRequest, BatchGetMembersResponse, GetMemberRequest, GetMemberResponse,
        GetSigningKeysRequest, GetSigningKeysResponse, LoginEmailRequest, LoginEmailResponse,
        Session, identity_service_server::IdentityService,
    },
    tokens::TokenSigner,
};

pub struct Identity {
    pool: PgPool,
    tokens: TokenSigner,
}

impl Identity {
    pub fn new(pool: PgPool, tokens: TokenSigner) -> Self {
        Self { pool, tokens }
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
        Ok(Response::new(GetSigningKeysResponse {
            keys: vec![self.tokens.public_key()],
        }))
    }

    async fn login_email(
        &self,
        request: Request<LoginEmailRequest>,
    ) -> Result<Response<LoginEmailResponse>, Status> {
        let LoginEmailRequest { email, password } = request.into_inner();
        let wrong_login = || Status::unauthenticated("wrong email or password");

        // 1. Do the email and password match?
        let member_id = passwords::check(&self.pool, &email, &password)
            .await
            .map_err(database_error)?
            .ok_or_else(wrong_login)?;

        // 2. Load the member, because the token carries their roles.
        let member = members::find(&self.pool, member_id)
            .await
            .map_err(database_error)?
            .ok_or_else(wrong_login)?;

        // 3. Sign a token for them.
        let (access_token, expires_at) = self.tokens.sign(&member).map_err(|error| {
            tracing::error!("cannot sign token: {error}");
            Status::internal("cannot create session")
        })?;

        Ok(Response::new(LoginEmailResponse {
            session: Some(Session {
                access_token,
                access_token_expires_at: Some(prost_types::Timestamp {
                    seconds: expires_at as i64,
                    nanos: 0,
                }),
                member: Some(member),
            }),
        }))
    }
}

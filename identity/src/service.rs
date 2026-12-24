//! The gRPC side of Identity: one function per rpc in identity_service.proto.

use std::collections::HashSet;

use sqlx::PgPool;
use tonic::{Request, Response, Status, metadata::MetadataMap};
use uuid::Uuid;

use crate::{
    members, passwords, pats,
    proto::{
        BatchGetMembersRequest, BatchGetMembersResponse, CreatePersonalAccessTokenRequest,
        CreatePersonalAccessTokenResponse, ExchangePersonalAccessTokenRequest,
        ExchangePersonalAccessTokenResponse, GetMemberRequest, GetMemberResponse,
        GetSigningKeysRequest, GetSigningKeysResponse, ListPersonalAccessTokensRequest,
        ListPersonalAccessTokensResponse, LoginEmailRequest, LoginEmailResponse, Member,
        RevokePersonalAccessTokenRequest, RevokePersonalAccessTokenResponse, Session,
        identity_service_server::IdentityService,
    },
    tokens::{self, TokenSigner},
};

pub struct Identity {
    pool: PgPool,
    tokens: TokenSigner,
}

impl Identity {
    pub fn new(pool: PgPool, tokens: TokenSigner) -> Self {
        Self { pool, tokens }
    }

    /// Finds out who is calling, for the rpcs that manage a member's own PATs.
    fn caller(&self, metadata: &MetadataMap) -> Result<Uuid, Status> {
        let token = metadata
            .get("authorization")
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.strip_prefix("Bearer "))
            .ok_or_else(|| Status::unauthenticated("no access token"))?;
        let claims = tokens::verify(token, &self.tokens.public_key().public_key_pem)
            .map_err(|_| Status::unauthenticated("invalid access token"))?;

        // Otherwise a leaked read-only PAT could create itself a better one.
        if claims.scopes.is_some() {
            return Err(Status::permission_denied(
                "log in yourself to manage personal access tokens",
            ));
        }
        Uuid::parse_str(&claims.sub).map_err(|_| Status::unauthenticated("invalid access token"))
    }

    /// Signs a token for a member and wraps it in a Session.
    fn session(
        &self,
        member: Member,
        scopes: Option<Vec<String>>,
        lifetime_seconds: u64,
    ) -> Result<Session, Status> {
        let (access_token, expires_at) = self
            .tokens
            .sign(&member, scopes, lifetime_seconds)
            .map_err(|error| {
                tracing::error!("cannot sign token: {error}");
                Status::internal("cannot create session")
            })?;
        Ok(Session {
            access_token,
            access_token_expires_at: Some(prost_types::Timestamp {
                seconds: expires_at as i64,
                nanos: 0,
            }),
            member: Some(member),
        })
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
        let session = self.session(member, None, tokens::LOGIN_SECONDS)?;
        Ok(Response::new(LoginEmailResponse {
            session: Some(session),
        }))
    }

    async fn create_personal_access_token(
        &self,
        request: Request<CreatePersonalAccessTokenRequest>,
    ) -> Result<Response<CreatePersonalAccessTokenResponse>, Status> {
        let member_id = self.caller(request.metadata())?;
        let CreatePersonalAccessTokenRequest {
            name,
            mut scopes,
            expires_in_days,
        } = request.into_inner();

        let name = name.trim();
        if name.is_empty() {
            return Err(Status::invalid_argument("name is required"));
        }
        scopes.sort();
        scopes.dedup();
        if scopes.is_empty() || !scopes.iter().all(|s| pats::SCOPES.contains(&s.as_str())) {
            return Err(Status::invalid_argument(
                "scopes must be tasks:read, tasks:write or both",
            ));
        }
        let days = match expires_in_days {
            0 => 30,
            1..=90 => expires_in_days as i32,
            _ => return Err(Status::invalid_argument("expires_in_days must be 1 to 90")),
        };

        let (secret, token) = pats::create(&self.pool, member_id, name, &scopes, days)
            .await
            .map_err(|error| {
                tracing::error!("cannot create token: {error}");
                Status::internal("cannot create token")
            })?;
        Ok(Response::new(CreatePersonalAccessTokenResponse {
            secret,
            token: Some(token),
        }))
    }

    async fn list_personal_access_tokens(
        &self,
        request: Request<ListPersonalAccessTokensRequest>,
    ) -> Result<Response<ListPersonalAccessTokensResponse>, Status> {
        let member_id = self.caller(request.metadata())?;
        let tokens = pats::list(&self.pool, member_id)
            .await
            .map_err(database_error)?;
        Ok(Response::new(ListPersonalAccessTokensResponse { tokens }))
    }

    async fn revoke_personal_access_token(
        &self,
        request: Request<RevokePersonalAccessTokenRequest>,
    ) -> Result<Response<RevokePersonalAccessTokenResponse>, Status> {
        let member_id = self.caller(request.metadata())?;
        let id = Uuid::parse_str(&request.into_inner().token_id)
            .map_err(|_| Status::invalid_argument("token_id must be a UUID"))?;
        let revoked = pats::revoke(&self.pool, member_id, id)
            .await
            .map_err(database_error)?;
        if !revoked {
            return Err(Status::not_found("no such token"));
        }
        Ok(Response::new(RevokePersonalAccessTokenResponse {}))
    }

    async fn exchange_personal_access_token(
        &self,
        request: Request<ExchangePersonalAccessTokenRequest>,
    ) -> Result<Response<ExchangePersonalAccessTokenResponse>, Status> {
        let refused = || Status::unauthenticated("token is wrong, expired or revoked");
        let grant = pats::redeem(&self.pool, &request.into_inner().secret)
            .await
            .map_err(database_error)?
            .ok_or_else(refused)?;
        let member = members::find(&self.pool, grant.member_id)
            .await
            .map_err(database_error)?
            .ok_or_else(refused)?;

        // Never let the short token outlive the PAT itself.
        let lifetime = tokens::PAT_SECONDS.min(grant.seconds_left.max(0) as u64);
        let session = self.session(member, Some(grant.scopes.clone()), lifetime)?;
        Ok(Response::new(ExchangePersonalAccessTokenResponse {
            session: Some(session),
            scopes: grant.scopes,
        }))
    }
}

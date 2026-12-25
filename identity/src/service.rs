//! The gRPC side of Identity: one function per rpc in identity_service.proto.

use std::collections::HashSet;

use sqlx::PgPool;
use tonic::{Request, Response, Status, metadata::MetadataMap};
use uuid::Uuid;

use crate::{
    members, passwords, pats,
    proto::{
        BatchGetMembersRequest, BatchGetMembersResponse, ChangePasswordRequest,
        ChangePasswordResponse, CreatePersonalAccessTokenRequest,
        CreatePersonalAccessTokenResponse, ExchangePersonalAccessTokenRequest,
        ExchangePersonalAccessTokenResponse, GetMemberRequest, GetMemberResponse,
        GetSigningKeysRequest, GetSigningKeysResponse, ListMembersRequest, ListMembersResponse,
        ListPersonalAccessTokensRequest, ListPersonalAccessTokensResponse, LoginEmailRequest,
        LoginEmailResponse, Member, MemberStatus, RevokePersonalAccessTokenRequest,
        RevokePersonalAccessTokenResponse, Session, SetMemberStatusRequest,
        SetMemberStatusResponse, UpdateProfileRequest, UpdateProfileResponse,
        identity_service_server::IdentityService,
    },
    tokens::{self, TokenSigner},
};

const MAX_NAME_LENGTH: usize = 60;
const MAX_BIO_LENGTH: usize = 160;
const MIN_PASSWORD_LENGTH: usize = 8;

/// Who is calling.
struct Caller {
    id: Uuid,
    is_admin: bool,
}

pub struct Identity {
    pool: PgPool,
    tokens: TokenSigner,
}

impl Identity {
    pub fn new(pool: PgPool, tokens: TokenSigner) -> Self {
        Self { pool, tokens }
    }

    /// Finds out who is calling, for the rpcs that need a login.
    fn caller(&self, metadata: &MetadataMap) -> Result<Caller, Status> {
        let token = metadata
            .get("authorization")
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.strip_prefix("Bearer "))
            .ok_or_else(|| Status::unauthenticated("no access token"))?;
        let claims = tokens::verify(token, &self.tokens.public_key().public_key_pem)
            .map_err(|_| Status::unauthenticated("invalid access token"))?;

        // Otherwise a leaked read-only PAT could create itself a better one.
        if claims.scopes.is_some() {
            return Err(Status::permission_denied("log in yourself to do this"));
        }
        let id = Uuid::parse_str(&claims.sub)
            .map_err(|_| Status::unauthenticated("invalid access token"))?;
        Ok(Caller {
            id,
            is_admin: claims.roles.iter().any(|role| role == "admin"),
        })
    }

    /// Changes a member and returns the new version of them.
    async fn change(
        &self,
        id: Uuid,
        changes: members::Changes,
        correlation_id: &str,
    ) -> Result<Member, Status> {
        members::change(&self.pool, id, changes, correlation_id)
            .await
            .map_err(database_error)?
            .ok_or_else(|| Status::not_found(format!("no member with id {id}")))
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

/// Threads one click through every service, and through the events too.
fn correlation_id(metadata: &MetadataMap) -> String {
    metadata
        .get("x-correlation-id")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_string()
}

/// Checks the address of a picture. Empty means: no picture.
fn avatar_url(text: &str) -> Result<Option<String>, Status> {
    let text = text.trim();
    if text.is_empty() {
        return Ok(None);
    }
    if !text.starts_with("https://") || text.len() > 500 || text.contains(char::is_whitespace) {
        return Err(Status::invalid_argument(
            "the picture must be an address that starts with https://",
        ));
    }
    Ok(Some(text.to_string()))
}

/// GitHub's own rule: up to 39 letters, digits and single hyphens in between.
fn github_username(text: &str) -> Result<String, Status> {
    let name = text.trim().trim_start_matches('@');
    let allowed = name.len() <= 39
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        && !name.starts_with('-')
        && !name.ends_with('-')
        && !name.contains("--");
    if !allowed {
        return Err(Status::invalid_argument("this is not a GitHub username"));
    }
    Ok(name.to_string())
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

    async fn list_members(
        &self,
        request: Request<ListMembersRequest>,
    ) -> Result<Response<ListMembersResponse>, Status> {
        self.caller(request.metadata())?;
        let members = members::all(&self.pool).await.map_err(database_error)?;
        Ok(Response::new(ListMembersResponse { members }))
    }

    async fn update_profile(
        &self,
        request: Request<UpdateProfileRequest>,
    ) -> Result<Response<UpdateProfileResponse>, Status> {
        let caller = self.caller(request.metadata())?;
        let correlation_id = correlation_id(request.metadata());
        let request = request.into_inner();

        let name = request.display_name.map(|name| name.trim().to_string());
        if let Some(name) = &name
            && !(1..=MAX_NAME_LENGTH).contains(&name.chars().count())
        {
            return Err(Status::invalid_argument(format!(
                "a name needs 1 to {MAX_NAME_LENGTH} letters"
            )));
        }
        let bio = request.bio.map(|bio| bio.trim().to_string());
        if bio
            .as_ref()
            .is_some_and(|bio| bio.chars().count() > MAX_BIO_LENGTH)
        {
            return Err(Status::invalid_argument(format!(
                "a bio can have at most {MAX_BIO_LENGTH} letters"
            )));
        }
        let changes = members::Changes {
            name,
            bio,
            github_username: request
                .github_username
                .as_deref()
                .map(github_username)
                .transpose()?,
            avatar_url: request.avatar_url.as_deref().map(avatar_url).transpose()?,
            status: None,
        };
        let member = self.change(caller.id, changes, &correlation_id).await?;
        Ok(Response::new(UpdateProfileResponse {
            member: Some(member),
        }))
    }

    async fn change_password(
        &self,
        request: Request<ChangePasswordRequest>,
    ) -> Result<Response<ChangePasswordResponse>, Status> {
        let caller = self.caller(request.metadata())?;
        let ChangePasswordRequest {
            current_password,
            new_password,
        } = request.into_inner();

        if new_password.chars().count() < MIN_PASSWORD_LENGTH {
            return Err(Status::invalid_argument(format!(
                "the new password needs at least {MIN_PASSWORD_LENGTH} characters"
            )));
        }
        let is_current = passwords::is_current(&self.pool, caller.id, &current_password)
            .await
            .map_err(database_error)?;
        if !is_current {
            return Err(Status::permission_denied("the current password is wrong"));
        }
        passwords::set(&self.pool, caller.id, &new_password)
            .await
            .map_err(|error| {
                tracing::error!("cannot save password: {error}");
                Status::internal("cannot save password")
            })?;
        Ok(Response::new(ChangePasswordResponse {}))
    }

    async fn set_member_status(
        &self,
        request: Request<SetMemberStatusRequest>,
    ) -> Result<Response<SetMemberStatusResponse>, Status> {
        let caller = self.caller(request.metadata())?;
        if !caller.is_admin {
            return Err(Status::permission_denied("only admins can do this"));
        }
        let correlation_id = correlation_id(request.metadata());
        let request = request.into_inner();
        let status = request.status();
        if status == MemberStatus::Unspecified {
            return Err(Status::invalid_argument("status is required"));
        }
        let id = Uuid::parse_str(&request.member_id)
            .map_err(|_| Status::invalid_argument("member_id must be a UUID"))?;
        if id == caller.id {
            // Otherwise the last admin could lock everyone out.
            return Err(Status::failed_precondition(
                "you cannot change your own status",
            ));
        }
        let changes = members::Changes {
            status: Some(status),
            ..Default::default()
        };
        let member = self.change(id, changes, &correlation_id).await?;
        Ok(Response::new(SetMemberStatusResponse {
            member: Some(member),
        }))
    }

    async fn create_personal_access_token(
        &self,
        request: Request<CreatePersonalAccessTokenRequest>,
    ) -> Result<Response<CreatePersonalAccessTokenResponse>, Status> {
        let member_id = self.caller(request.metadata())?.id;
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
        let member_id = self.caller(request.metadata())?.id;
        let tokens = pats::list(&self.pool, member_id)
            .await
            .map_err(database_error)?;
        Ok(Response::new(ListPersonalAccessTokensResponse { tokens }))
    }

    async fn revoke_personal_access_token(
        &self,
        request: Request<RevokePersonalAccessTokenRequest>,
    ) -> Result<Response<RevokePersonalAccessTokenResponse>, Status> {
        let member_id = self.caller(request.metadata())?.id;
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

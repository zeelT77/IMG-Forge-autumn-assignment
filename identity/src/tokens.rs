//! Access tokens: Identity signs them with a private key that never leaves this
//! service. Everyone else checks them with the public key from GetSigningKeys.

use std::{
    error::Error,
    fs::{self, OpenOptions},
    io::{ErrorKind, Write},
    time::{SystemTime, UNIX_EPOCH},
};

use ed25519_dalek::{
    SigningKey,
    pkcs8::{DecodePrivateKey, EncodePrivateKey, EncodePublicKey, spki::der::pem::LineEnding},
};
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};

use crate::proto::{self, Member, MemberKind};

const ISSUER: &str = "forge-identity";
/// How long a token from a normal login works.
pub const LOGIN_SECONDS: u64 = 60 * 60;
/// How long a token from a PAT works. It is short, so that a revoked PAT stops
/// working soon.
pub const PAT_SECONDS: u64 = 5 * 60;

/// What is written inside a token. Anyone can read it, but nobody can change it
/// without breaking the signature.
#[derive(Debug, Serialize, Deserialize)]
pub struct Claims {
    /// Who made the token.
    pub iss: String,
    /// Subject: the member's ID.
    pub sub: String,
    /// "human" or "bot".
    pub kind: String,
    /// Platform roles, e.g. "admin". Project roles live in Tracker.
    pub roles: Vec<String>,
    /// Only in tokens that came from a PAT: what the token may be used for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scopes: Option<Vec<String>>,
    /// Issued at and expires at, in seconds since 1970.
    pub iat: u64,
    pub exp: u64,
}

pub struct TokenSigner {
    private_key: EncodingKey,
    public_key: proto::SigningKey,
}

impl TokenSigner {
    /// Reads the private key from a file. The first time, it creates the file.
    pub fn load_or_create(path: &str) -> Result<Self, Box<dyn Error>> {
        match fs::read_to_string(path) {
            Ok(pem) => {
                let key = SigningKey::from_pkcs8_pem(&pem)
                    .map_err(|error| format!("{path} is not a valid key: {error}"))?;
                Self::new(&key)
            }
            Err(error) if error.kind() == ErrorKind::NotFound => {
                let key = random_key()?;
                save_key(path, &key)?;
                tracing::warn!("created a new signing key in {path}");
                Self::new(&key)
            }
            Err(error) => Err(format!("cannot read {path}: {error}").into()),
        }
    }

    /// A key that exists only in memory, for tests.
    pub fn temporary() -> Result<Self, Box<dyn Error>> {
        Self::new(&random_key()?)
    }

    fn new(key: &SigningKey) -> Result<Self, Box<dyn Error>> {
        let private_pem = key.to_pkcs8_pem(LineEnding::LF)?;
        let public = key.verifying_key();
        // A short name for the key, taken from the key itself.
        let key_id = public.as_bytes()[..8]
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();

        Ok(Self {
            private_key: EncodingKey::from_ed_pem(private_pem.as_bytes())?,
            public_key: proto::SigningKey {
                key_id,
                algorithm: "EdDSA".to_string(),
                public_key_pem: public.to_public_key_pem(LineEnding::LF)?,
            },
        })
    }

    pub fn public_key(&self) -> proto::SigningKey {
        self.public_key.clone()
    }

    /// Makes a signed token for a member. Also returns when it expires.
    /// Pass scopes only for a token that came from a PAT.
    pub fn sign(
        &self,
        member: &Member,
        scopes: Option<Vec<String>>,
        lifetime_seconds: u64,
    ) -> Result<(String, u64), Box<dyn Error>> {
        let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
        let kind = match member.kind() {
            MemberKind::Bot => "bot",
            _ => "human",
        };
        let claims = Claims {
            iss: ISSUER.to_string(),
            sub: member.member_id.clone(),
            kind: kind.to_string(),
            roles: member.platform_roles.clone(),
            scopes,
            iat: now,
            exp: now + lifetime_seconds,
        };

        let mut header = Header::new(Algorithm::EdDSA);
        header.kid = Some(self.public_key.key_id.clone());
        let token = jsonwebtoken::encode(&header, &claims, &self.private_key)?;
        Ok((token, claims.exp))
    }
}

/// Checks the signature, issuer and expiry using only the public key.
/// Tracker, Chat and the gateway will do the same in their own languages.
pub fn verify(token: &str, public_key_pem: &str) -> Result<Claims, jsonwebtoken::errors::Error> {
    let mut rules = Validation::new(Algorithm::EdDSA);
    rules.set_issuer(&[ISSUER]);
    rules.set_required_spec_claims(&["iss", "sub", "exp"]);
    let key = DecodingKey::from_ed_pem(public_key_pem.as_bytes())?;
    Ok(jsonwebtoken::decode::<Claims>(token, &key, &rules)?.claims)
}

fn random_key() -> Result<SigningKey, Box<dyn Error>> {
    let mut secret = [0u8; 32];
    getrandom::fill(&mut secret)?;
    Ok(SigningKey::from_bytes(&secret))
}

fn save_key(path: &str, key: &SigningKey) -> Result<(), Box<dyn Error>> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    // On Linux, only this user may read the file.
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);

    let pem = key.to_pkcs8_pem(LineEnding::LF)?;
    options.open(path)?.write_all(pem.as_bytes())?;
    Ok(())
}

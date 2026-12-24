pub mod db;
pub mod members;
pub mod passwords;
pub mod pats;
pub mod service;
pub mod tokens;

/// Rust types generated from contracts/proto/forge/identity/v1 by build.rs.
pub mod proto {
    tonic::include_proto!("forge.identity.v1");
}

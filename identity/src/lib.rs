pub mod agents;
pub mod db;
pub mod events;
pub mod members;
pub mod passwords;
pub mod pats;
pub mod service;
pub mod tokens;

/// Rust types generated from contracts/proto/forge by build.rs.
pub mod proto {
    tonic::include_proto!("forge.identity.v1");
    tonic::include_proto!("forge.events.v1");
}

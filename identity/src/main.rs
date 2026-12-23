use std::net::SocketAddr;

use identity::{
    db, proto::identity_service_server::IdentityServiceServer, service::Identity,
    tokens::TokenSigner,
};
use tonic::transport::Server;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt::init();

    let pool = db::connect(db::options()?).await?;
    tracing::info!("connected to the identity database");

    let key_file = std::env::var("IDENTITY_SIGNING_KEY_FILE")
        .unwrap_or_else(|_| "signing-key.pem".to_string());
    let tokens = TokenSigner::load_or_create(&key_file)?;

    // Local default. Docker will set IDENTITY_ADDR=0.0.0.0:50051.
    let addr: SocketAddr = std::env::var("IDENTITY_ADDR")
        .unwrap_or_else(|_| "127.0.0.1:50051".to_string())
        .parse()?;

    tracing::info!("identity listening on {addr}");
    Server::builder()
        .add_service(IdentityServiceServer::new(Identity::new(pool, tokens)))
        .serve_with_shutdown(addr, async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}

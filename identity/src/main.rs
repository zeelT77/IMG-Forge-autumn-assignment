use std::net::SocketAddr;

use identity::{
    agents, db, events, proto::identity_service_server::IdentityServiceServer, service::Identity,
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

    match std::env::var("AGENT_TOKEN") {
        Ok(secret) if !secret.is_empty() => agents::prepare(&pool, &secret).await?,
        _ => tracing::info!("AGENT_TOKEN is not set, so there are no AI agents"),
    }

    // Runs next to the server for as long as it lives.
    tokio::spawn(events::publish_forever(
        pool.clone(),
        events::rabbitmq_address()?,
    ));

    // Local default. Docker will set IDENTITY_ADDR=0.0.0.0:50051.
    let addr: SocketAddr = std::env::var("IDENTITY_ADDR")
        .unwrap_or_else(|_| "127.0.0.1:50051".to_string())
        .parse()?;

    tracing::info!("identity listening on {addr}");
    Server::builder()
        // One log line for every rpc. The correlation ID is the same in every
        // service, so one click can be followed through all of them.
        .trace_fn(|request| {
            let correlation_id = request
                .headers()
                .get("x-correlation-id")
                .and_then(|value| value.to_str().ok())
                .unwrap_or("");
            tracing::info!(correlation_id, "{}", request.uri().path());
            tracing::Span::none()
        })
        .add_service(IdentityServiceServer::new(Identity::new(pool, tokens)))
        .serve_with_shutdown(addr, async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}

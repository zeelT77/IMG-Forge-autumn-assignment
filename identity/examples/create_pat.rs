//! Creates a personal access token and prints how to give it to Claude Code.
//! The settings page will do this later. With the server running:
//!   cargo run --example create_pat -- ravi@example.com forge-dev

use identity::proto::{
    CreatePersonalAccessTokenRequest, LoginEmailRequest,
    identity_service_client::IdentityServiceClient,
};
use tonic::Request;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let (Some(email), Some(password)) = (args.next(), args.next()) else {
        return Err("usage: cargo run --example create_pat -- <email> <password>".into());
    };

    let mut client = IdentityServiceClient::connect("http://127.0.0.1:50051").await?;
    let login = client
        .login_email(LoginEmailRequest { email, password })
        .await?;
    let session = login.into_inner().session.ok_or("no session")?;

    let mut request = Request::new(CreatePersonalAccessTokenRequest {
        name: "Claude Code".to_string(),
        scopes: vec!["tasks:read".to_string(), "tasks:write".to_string()],
        expires_in_days: 30,
    });
    let authorization = format!("Bearer {}", session.access_token).parse()?;
    request
        .metadata_mut()
        .insert("authorization", authorization);
    let secret = client
        .create_personal_access_token(request)
        .await?
        .into_inner()
        .secret;

    println!("Your token works for 30 days and is shown only now. Keep it secret:\n\n{secret}\n");
    println!("Connect Claude Code with:\n");
    println!(
        "claude mcp add --scope user --transport http forge http://127.0.0.1:8000/mcp --header \"Authorization: Bearer {secret}\""
    );
    Ok(())
}

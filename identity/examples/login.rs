//! Logs in and checks the token the way Tracker will. With the server running:
//!   cargo run --example login -- asha@example.com forge-dev

use identity::{
    proto::{
        GetSigningKeysRequest, LoginEmailRequest, identity_service_client::IdentityServiceClient,
    },
    tokens,
};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let (Some(email), Some(password)) = (args.next(), args.next()) else {
        return Err("usage: cargo run --example login -- <email> <password>".into());
    };

    let mut client = IdentityServiceClient::connect("http://127.0.0.1:50051").await?;

    let login = LoginEmailRequest { email, password };
    let session = match client.login_email(login).await {
        Ok(response) => response.into_inner().session.ok_or("no session")?,
        Err(status) => {
            println!("{:?}: {}", status.code(), status.message());
            return Ok(());
        }
    };
    println!("token:\n{}\n", session.access_token);

    // Another service needs only the public key to check the token.
    let keys = client.get_signing_keys(GetSigningKeysRequest {}).await?;
    let key = &keys.into_inner().keys[0];
    let claims = tokens::verify(&session.access_token, &key.public_key_pem)?;
    println!("signature is valid, and the token says:\n{claims:#?}");
    Ok(())
}

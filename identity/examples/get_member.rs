//! Small test client. With the server running in another terminal:
//!   cargo run --example get_member
//!   cargo run --example get_member -- <member_id>

use identity::proto::{GetMemberRequest, identity_service_client::IdentityServiceClient};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let member_id = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "00000000-0000-4000-8000-000000000001".to_string());

    let mut client = IdentityServiceClient::connect("http://127.0.0.1:50051").await?;
    match client.get_member(GetMemberRequest { member_id }).await {
        Ok(response) => println!("{:#?}", response.into_inner().member),
        Err(status) => println!("{:?}: {}", status.code(), status.message()),
    }
    Ok(())
}

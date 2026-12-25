// Runs before every compile: turns the shared .proto files into Rust code.
// protox reads the .proto files in pure Rust, so nobody has to install protoc.

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let proto_root = "../contracts/proto";
    println!("cargo:rerun-if-changed={proto_root}");
    // The SQL files are built into the program, so rebuild when they change.
    println!("cargo:rerun-if-changed=migrations");

    let files = protox::compile(["forge/identity/v1/identity_service.proto"], [proto_root])?;
    tonic_prost_build::configure().compile_fds(files)?;

    // The events use Member too. extern_path says: we already have it.
    let events = [
        "forge/events/v1/envelope.proto",
        "forge/events/v1/member_events.proto",
    ];
    let files = protox::compile(events, [proto_root])?;
    tonic_prost_build::configure()
        .extern_path(".forge.identity.v1", "crate::proto")
        .compile_fds(files)?;
    Ok(())
}

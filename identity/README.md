# identity (Rust)

The kernel: Members, roles, tokens, PATs and member events.
Right now it answers `GetMember` and `BatchGetMembers` from fake data.

```
build.rs                 generates Rust types from ../contracts/proto
src/main.rs              starts the gRPC server
src/service.rs           one function per rpc, plus tests
examples/get_member.rs   small test client
```

## Run (from `identity/`)

```bash
cargo run                         # server on 127.0.0.1:50051
cargo run --example get_member    # in a second terminal
cargo test
```

`IDENTITY_ADDR` changes the listen address.

If the repo is in a synced folder (OneDrive), set `CARGO_TARGET_DIR` to a folder outside it,
because build output is hundreds of MB.

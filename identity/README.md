# identity (Rust)

The kernel: Members, roles, tokens, PATs and member events.
Right now it answers `GetMember` and `BatchGetMembers` from Postgres.

```
build.rs                 generates Rust types from ../contracts/proto
migrations/              SQL that creates the tables, run once at startup
seed/dev.sql             sample members
src/main.rs              connects to Postgres and starts the gRPC server
src/db.rs                database address, login and migrations
src/members.rs           SQL for reading members
src/service.rs           one function per rpc
examples/                seed: add sample members; get_member: small test client
tests/members.rs         tests against the real Postgres
```

## Run (from `identity/`)

Start Postgres first: `docker compose up -d` in `deploy/`.

```bash
cargo run --example seed          # once: adds the sample members
cargo run                         # server on 127.0.0.1:50051
cargo run --example get_member    # in a second terminal
cargo test
```

## Settings

| Variable | Default |
|---|---|
| `IDENTITY_DB_PASSWORD` | read from `deploy/.env` |
| `IDENTITY_DB_HOST` | `127.0.0.1` |
| `IDENTITY_DB_PORT` | `5432` |
| `IDENTITY_ADDR` | `127.0.0.1:50051` |

If the repo is in a synced folder (OneDrive), set `CARGO_TARGET_DIR` to a folder outside it,
because build output is hundreds of MB.

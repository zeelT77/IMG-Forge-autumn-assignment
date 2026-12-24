# identity (Rust)

The kernel: Members, roles, tokens, PATs and member events.
Right now it has member lookup, email login and personal access tokens (PATs).

```
build.rs                 generates Rust types from ../contracts/proto
migrations/              SQL that creates the tables, run once at startup
seed/dev.sql             sample members
src/main.rs              connects to Postgres and starts the gRPC server
src/db.rs                database address, login and migrations
src/members.rs           SQL for reading members
src/passwords.rs         storing and checking passwords (argon2)
src/pats.rs              personal access tokens, for programs such as Claude Code
src/tokens.rs            signing and checking access tokens (EdDSA JWT, 60 minutes)
src/service.rs           one function per rpc
examples/                seed: add sample members; get_member, login, create_pat: small clients
tests/                   tests against the real Postgres
```

## Run (from `identity/`)

Start Postgres first: `docker compose up -d` in `deploy/`.

```bash
cargo run --example seed          # adds the sample members, password forge-dev
cargo run                         # server on 127.0.0.1:50051
cargo run --example get_member    # in a second terminal
cargo run --example login -- asha@example.com forge-dev
cargo run --example create_pat -- ravi@example.com forge-dev
cargo test
```

## Settings

| Variable | Default |
|---|---|
| `IDENTITY_DB_PASSWORD` | read from `deploy/.env` |
| `IDENTITY_DB_HOST` | `127.0.0.1` |
| `IDENTITY_DB_PORT` | `5432` |
| `IDENTITY_ADDR` | `127.0.0.1:50051` |
| `IDENTITY_SIGNING_KEY_FILE` | `signing-key.pem`, created on first start |

`signing-key.pem` is secret and git-ignored. Whoever has it can log in as anyone.
Deleting it creates a new key and logs everyone out.

If the repo is in a synced folder (OneDrive), set `CARGO_TARGET_DIR` to a folder outside it,
because build output is hundreds of MB.

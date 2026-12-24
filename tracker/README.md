# tracker (Go)

Projects, project roles, tasks, handoffs, comments and the timeline.

```
buf.gen.yaml                 generates Go types from ../contracts/proto into gen/
cmd/tracker/main.go          connects everything and starts the gRPC server
cmd/demo/main.go             a tour with the sample members
internal/auth/               checks Identity's tokens
internal/service/service.go  projects, members and permission checks
internal/service/tasks.go    everything about tasks
internal/store/              all of the SQL
internal/store/migrations/   SQL that creates the tables, run once at startup
```

## Set up (from `tracker/`)

Once, and again whenever a contract changes:

```bash
buf generate
```

## Run

Start Postgres (`docker compose up -d` in `deploy/`) and Identity (`cargo run` in `identity/`) first.

```bash
go run ./cmd/tracker    # server on 127.0.0.1:50052
go run ./cmd/demo       # in another terminal
go test ./...           # needs only Postgres
```

## Who may do what

| | Admin | Mentor of the project | Developer of the project | Others |
|---|---|---|---|---|
| Create projects, add members | yes | no | no | no |
| Create, edit, hand off and approve tasks | yes | yes | no | no |
| Move a task | yes | yes | only their own | no |
| Read and write internal comments | yes | yes | no | no |
| See the project, comment | yes | yes | yes | no (`NOT_FOUND`) |

- A developer moves their own tasks between Todo, In Progress, In Review and Blocked.
- `SubmitForReview` does the same as moving a task to In Review.
- Done is only reached with `ApproveTask`, from In Review.
- Bots can never hand off or approve a task.
- A token from a personal access token can only use the rpcs that its scopes allow. It can
  never approve a task or manage projects.
- An edit with an old `expected_version` fails with `ABORTED`.

## Settings

| Variable | Default |
|---|---|
| `TRACKER_DB_PASSWORD` | read from `deploy/.env` |
| `TRACKER_DB_HOST` | `127.0.0.1` |
| `TRACKER_DB_PORT` | `5432` |
| `TRACKER_ADDR` | `127.0.0.1:50052` |
| `IDENTITY_TARGET` | `127.0.0.1:50051` |

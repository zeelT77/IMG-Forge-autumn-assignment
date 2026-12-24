# tracker (Go)

Projects, project roles and tasks. Comments, handoffs and the timeline come next.

```
buf.gen.yaml                 generates Go types from ../contracts/proto into gen/
cmd/tracker/main.go          connects everything and starts the gRPC server
cmd/demo/main.go             a tour with the sample members
internal/auth/               checks Identity's tokens
internal/service/            one method per rpc, and the permission checks
internal/store/              all of the SQL
internal/store/migrations/   SQL that creates the tables, run once at startup
```

## Set up (from `tracker/`, once, and again when a contract changes)

```bash
go mod download google.golang.org/grpc google.golang.org/grpc/cmd/protoc-gen-go-grpc google.golang.org/protobuf
buf generate
go mod tidy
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
| Create tasks | yes | yes | no | no |
| See the project and its tasks | yes | yes | yes | no (`NOT_FOUND`) |

## Settings

| Variable | Default |
|---|---|
| `TRACKER_DB_PASSWORD` | read from `deploy/.env` |
| `TRACKER_DB_HOST` | `127.0.0.1` |
| `TRACKER_DB_PORT` | `5432` |
| `TRACKER_ADDR` | `127.0.0.1:50052` |
| `IDENTITY_TARGET` | `127.0.0.1:50051` |

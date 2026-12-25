# tracker (Go)

Projects, project roles, tasks, planning, reviews, notifications and progress.

```
buf.gen.yaml                 generates Go types from ../contracts/proto into gen/
cmd/tracker/main.go          connects everything and starts the gRPC server
cmd/demo/main.go             a tour with the sample members
internal/auth/               checks Identity's tokens
internal/events/             listens to RabbitMQ for members who changed or left
internal/progress/           the rules for points, levels, streaks and badges
internal/service/service.go  projects, members and permission checks
internal/service/tasks.go    creating, moving, handing off and reviewing tasks
internal/service/planning.go labels, milestones, checklists and dependencies
internal/service/progress.go notifications and progress
internal/service/reminders.go  private reminders
internal/store/              all of the SQL
internal/store/migrations/   SQL that creates the tables, run once at startup
```

## Set up (from `tracker/`)

Once, and again whenever a contract changes:

```bash
buf generate
go mod tidy
```

## Run

Start Postgres and RabbitMQ (`docker compose up -d` in `deploy/`) and Identity (`cargo run` in `identity/`) first.

```bash
go run ./cmd/tracker    # server on 127.0.0.1:50052
go run ./cmd/demo       # in another terminal
go test ./...           # needs only Postgres
```

## Who may do what

| | Admin | Mentor of the project | Developer of the project | Others |
|---|---|---|---|---|
| Create and change projects, add and remove members | yes | no | no | no |
| Labels and milestones | yes | yes | no | no |
| Create, edit, hand off and review tasks | yes | yes | no | no |
| Move a task, change its checklist | yes | yes | only their own | no |
| Read and write internal comments | yes | yes | no | no |
| See the project, comment | yes | yes | yes | no (`NOT_FOUND`) |

- A developer moves their own tasks between Todo, In Progress, In Review and Blocked.
- `SubmitForReview` does the same as moving a task to In Review.
- Done is only reached with `ApproveTask`, from In Review. `RequestChanges` sends a task back and needs a note.
- Bots can never hand off, approve or send back a task.
- A token from a personal access token can only use the rpcs that its scopes allow. It can
  never approve a task or manage projects.
- An edit with an old `expected_version` fails with `ABORTED`.
- Two tasks can never wait for each other, not even through other tasks.

## Points

| What | Points |
|---|---|
| A finished task | 10 for each point of its estimate, or 20 without one |
| Approved on the first try | 5 |
| Handed in by the due date | 5 |
| Reviewing someone else's task | 5 |

Points are never stored. They are counted from the timeline each time, so they are always right, also
when a task is opened again. Approving your own task earns nothing. Nobody can see another member's points.

## Names of members

Identity owns the members. Tracker keeps a copy of each name and photo in `member_cache`, and updates it when
Identity says `member.updated` on RabbitMQ. If Tracker is down, the message waits in the queue `tracker.members`.
Each member has a version number, so an old message that arrives late changes nothing.

## Settings

| Variable | Default |
|---|---|
| `TRACKER_DB_PASSWORD` | read from `deploy/.env` |
| `TRACKER_DB_HOST` | `127.0.0.1` |
| `TRACKER_DB_PORT` | `5432` |
| `TRACKER_ADDR` | `127.0.0.1:50052` |
| `IDENTITY_TARGET` | `127.0.0.1:50051` |
| `RABBITMQ_USER`, `RABBITMQ_PASSWORD` | read from `deploy/.env` |
| `RABBITMQ_HOST`, `RABBITMQ_PORT` | `127.0.0.1`, `5672` |
| `FORGE_TIME_ZONE` | `Asia/Kolkata`, decides when a day or a week starts |

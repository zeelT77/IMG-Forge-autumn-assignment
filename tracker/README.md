# tracker (Go)

Projects, project roles, tasks, planning, reviews, notifications and progress.

```
buf.gen.yaml                 generates Go types from ../contracts/proto into gen/
cmd/tracker/main.go          connects everything and starts the gRPC server
cmd/demo/main.go             a tour with the sample members
cmd/github-setup/main.go     connects Forge to GitHub, once
internal/auth/               checks Identity's tokens
internal/events/             listens to RabbitMQ for members who changed or left, and announces task events
internal/github/             reads GitHub's messages, and marks pull requests as ready
internal/progress/           the rules for points, levels, streaks and badges
internal/service/service.go  projects, members and permission checks
internal/service/tasks.go    creating, moving, handing off and reviewing tasks
internal/service/planning.go labels, milestones, checklists and dependencies
internal/service/progress.go notifications and progress
internal/service/reminders.go  private reminders
internal/service/github.go   receives what GitHub sends
internal/service/agents.go   what only the AI agents may ask, and the log of their runs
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

Start Postgres and RabbitMQ (`docker compose up -d --wait postgres rabbitmq` in `deploy/`) and Identity (`cargo run` in `identity/`) first.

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

## Pull requests

GitHub sends a message for each pull request, review and finished workflow. The gateway passes it on to
`ReceiveGithubEvent`, the only rpc without an access token. Tracker checks GitHub's signature first.

1. A pull request belongs to the task whose key is in its branch or title, e.g. `chk-142-dark-mode`. The
   repository must be the one in the project's settings.
2. When a task moves to In Review, `internal/github/app.go` marks its drafts as ready. If GitHub does not
   answer, it tries again later.
3. Test results and reviews go into the timeline. The developer gets a notification about a failure or a review.
4. Nothing on GitHub changes the state of a task. Only a person approves, and only in Forge.

Messages can arrive twice or in the wrong order. Each delivery is handled once, and older news never replaces
newer news.

Set it up once with `go run ./cmd/github-setup`. An AI review can be added later as one more GitHub Actions job:
whatever it writes as a pull request review appears in the timeline without any change here.

## Names of members

Identity owns the members. Tracker keeps a copy of each name and photo in `member_cache`, and updates it when
Identity says `member.updated` on RabbitMQ. If Tracker is down, the message waits in the queue `tracker.members`.
Each member has a version number, so an old message that arrives late changes nothing.

## Task events

When a task is created, handed off, submitted for review, approved or sent back, Tracker saves the change
**and** an event in one transaction. Work in the background then sends the event to `forge.events` on RabbitMQ
(the names are in `contracts/proto/forge/events/v1/task_events.proto`). If RabbitMQ is down, the events wait in
the table `outbox_events`. The triage agent listens to `task.created`. An event can arrive twice, so each has an id.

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
| `GITHUB_APP_ID`, `GITHUB_WEBHOOK_SECRET` | read from `deploy/.env`, made by `cmd/github-setup` |
| `GITHUB_APP_KEY_FILE` | `../deploy/keys/github-app.pem` |
| `FORGE_TIME_ZONE` | `Asia/Kolkata`, decides when a day or a week starts |

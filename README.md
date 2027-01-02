# IMG Forge

A task tracker for IMG. A mentor hands a task to a developer, the developer opens a pull request,
CI and an AI review it, and the mentor approves. It is built as independent services in four
languages that share only contracts, never code or databases.

## Run it

You need only [Docker](https://www.docker.com/products/docker-desktop/). From the root of the repo:

```bash
cd deploy
cp .env.example .env                    # once, then change the passwords
docker compose up -d --build --wait     # the first time takes some minutes
docker compose run --rm seed            # sample members, projects, tasks and chats
```

Open http://localhost:3000 and log in. The password is `forge-dev` for everyone.

| Log in as           | Role      |
|---------------------|-----------|
| `ravi@example.com`  | Mentor    |
| `meera@example.com` | Developer |
| `asha@example.com`  | Admin     |

If port 3000 is busy, set `FORGE_PORT=3001` in `deploy/.env`, run `docker compose up -d --wait` again,
and open http://localhost:3001.

Run these in `deploy/`:

| To...                      | Command                          |
|----------------------------|----------------------------------|
| see what runs              | `docker compose ps`              |
| read the log of a service  | `docker compose logs -f tracker` |
| stop, and keep the data    | `docker compose down`            |
| stop, and delete all data  | `docker compose down -v`         |

## Test it

The tests run outside Docker. `powershell -ExecutionPolicy Bypass -File scripts\check-tools.ps1` shows which
tools are missing on Windows. You also need [buf](https://buf.build/docs/cli/installation/), which checks the
contracts and makes the types for Tracker, Gateway and Chat.

**1. Start the database.** Identity, Tracker and Chat need it, and `deploy/.env` from above. Each test makes its own
tables and removes them, so your data is safe.

```bash
cd deploy
docker compose up -d --wait postgres rabbitmq
```

**2. Set up once**, and again when a contract changes. Start each line from the root of the repo.

| Folder      | Command                                                     |
|-------------|-------------------------------------------------------------|
| `tracker/`  | `buf generate`                                              |
| `gateway/`  | `npm ci`, then `npm run generate`                           |
| `chat/`     | `npm ci`, then `npm run generate`                           |
| `frontend/` | `npm ci`                                                    |
| `ai/`       | Make the Python environment as in [ai/README.md](ai/README.md) |

**3. Run the tests.**

| Folder       | Command                          | Needs the database |
|--------------|----------------------------------|--------------------|
| `contracts/` | `buf lint`                       | no                 |
| `identity/`  | `cargo test`                     | yes                |
| `tracker/`   | `go test ./...`                  | yes                |
| `gateway/`   | `npm test`                       | no                 |
| `chat/`      | `npm test`                       | yes                |
| `frontend/`  | `npm test`                       | no                 |
| `ai/`        | `python -m pytest`               | no                 |

GitHub Actions runs all of them for every pull request, and also starts the whole system
([ci.yml](.github/workflows/ci.yml)).

**4. Check that each service stands alone.** With everything running, in `deploy/`:

```bash
docker compose stop identity            # open tasks and chat go on, only new logins wait
docker compose up -d --wait identity

# Tracker may not open Identity's database. This must fail with "permission denied":
docker compose exec postgres psql -U tracker_svc -d identity -c "select 1;"
```

## Services

| Folder                             | Language   | What it does                                               | Database |
|------------------------------------|------------|------------------------------------------------------------|----------|
| [`identity/`](identity/README.md)  | Rust       | Members, roles, login and access tokens                    | yes      |
| [`tracker/`](tracker/README.md)    | Go         | Projects, tasks, handoffs, reviews and the timeline        | yes      |
| [`chat/`](chat/README.md)          | TypeScript | Project rooms, task threads and direct messages            | yes      |
| [`gateway/`](gateway/README.md)    | TypeScript | The public REST API: passes requests on, combines answers  | no       |
| [`ai/`](ai/README.md)              | Python     | MCP server for mentors, AI agents and the AI review        | no       |
| [`frontend/`](frontend/README.md)  | TypeScript | The website                                                | no       |
| [`contracts/`](contracts/README.md)| Protobuf   | The only thing the services share                          | -        |
| [`deploy/`](deploy/README.md)      | -          | Docker Compose and the database setup                      | -        |

Services ask each other over gRPC, and announce what happened as events on RabbitMQ. Each has its own database
user, which cannot open another service's database.

## Optional parts

Forge works without these.

- **Claude Code:** log in as a mentor, make a token under Settings, "Access tokens", and run the
  `claude mcp add` command it shows.
- **AI agents:** put a free Gemini key in `deploy/.env`. See [deploy/README.md](deploy/README.md#switch-on-the-ai-agents).
- **GitHub and the AI review:** see [deploy/README.md](deploy/README.md#connect-github) and
  [ai/README.md](ai/README.md#the-ai-review).

## More

- To run a service by hand while you change it, see the README in its folder.
- [Phase 1 architecture plan](docs/IMG-Forge-Phase-1-Architecture-Plan-v3.pdf)
- Not built yet: login with Channel i, and sign-up with a code by email.

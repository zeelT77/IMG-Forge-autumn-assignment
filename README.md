# IMG Forge

A task tracker for IMG, built as independent microservices in four languages that share only
Protocol Buffers contracts and talk over gRPC and RabbitMQ events.

See `docs/` for the Phase 1 architecture plan.

## Services

| Folder       | Service                 | Language   | Owns                                                  |
|--------------|-------------------------|------------|-------------------------------------------------------|
| `contracts/` | Shared contracts        | Protobuf   | RPC and event definitions (the only shared thing)     |
| `identity/`  | Identity (the kernel)   | Rust       | Members, roles, tokens, PATs, member events           |
| `tracker/`   | Tracker                 | Go         | Projects, memberships, tasks, handoffs, timeline      |
| `gateway/`   | API gateway / BFF       | TypeScript | Public REST door, OAuth, response composition         |
| `ai/`        | AI, MCP & Agents        | Python     | Mentor MCP server, AI agents, AI review (no database) |
| `frontend/`  | Website                 | TypeScript | What people see and click; talks only to the gateway  |
| `chat/`      | Chat                    | TypeScript | Rooms, messages, who is online                        |
| `deploy/`    | Docker Compose, seed    | -          | One `docker compose up` for everything                |

Each service is a separate codebase with its own build, Dockerfile and database user.
No service imports another service's code or reads another service's database.

## Quick start

You need only Docker.

```bash
cd deploy
cp .env.example .env                    # then change the passwords
docker compose up -d --build --wait     # everything: http://localhost:3000
docker compose run --rm seed            # sample members, projects, tasks and chats
```

Log in as `ravi@example.com` (mentor), `meera@example.com` (developer) or `asha@example.com`
(admin). The password is `forge-dev`. More in `deploy/README.md`, also how to switch on the AI agents.

## Status

| Checkpoint | Scope | State |
|---|---|---|
| 15 Nov | Proposal, contracts, ER diagrams, wireframes | Done (`docs/`) |
| 8 Dec  | Identity, Tracker, gateway, MCP over gRPC + events | Done |
| 28 Dec | Chat, GitHub review pipeline, frontend | Done |
| 5 Jan  | Final demo | Docker, sample data, AI review and agents are done |

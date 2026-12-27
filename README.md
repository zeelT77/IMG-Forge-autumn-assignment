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
| `ai/`        | AI, MCP & Agents        | Python     | Mentor MCP server, Claude agents (no domain database) |
| `frontend/`  | Website                 | TypeScript | What people see and click; talks only to the gateway  |
| `chat/`      | Chat (28 Dec)           | TypeScript | Channels, messages, presence                          |
| `deploy/`    | Docker Compose, seed    | -          | One `docker compose up` for everything                |

Each service is a separate codebase with its own build, Dockerfile and database user.
No service imports another service's code or reads another service's database.

## Quick start

```bash
cd deploy
cp .env.example .env
docker compose up --build
```

(Filled in as services land.)

## Status

| Checkpoint | Scope | State |
|---|---|---|
| 15 Nov | Proposal, contracts, ER diagrams, wireframes | Done (`docs/`) |
| 8 Dec  | Identity, Tracker, gateway, MCP over gRPC + events | In progress |
| 28 Dec | Chat, GitHub review pipeline, frontend | In progress (frontend and pipeline done, without the AI review) |
| 5 Jan  | Final demo | Not started |

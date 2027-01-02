# deploy

Everything in Docker: all services, the website, one PostgreSQL server (a separate database and
user per service) and RabbitMQ.

## Run

```bash
cd deploy
cp .env.example .env                    # once, then change the passwords
docker compose up -d --build --wait     # the first time takes some minutes
docker compose run --rm seed            # sample members, projects, tasks and chats
```

Open http://localhost:3000 and log in as `ravi@example.com` (mentor), `meera@example.com`
(developer) or `asha@example.com` (admin). The password is `forge-dev`.

| Container  | From this computer             | What it is                                          |
|------------|--------------------------------|-----------------------------------------------------|
| `web`      | http://localhost:3000          | The website, and the door to `gateway` and `chat`   |
| `mcp`      | http://localhost:8000/mcp      | For Claude Code                                     |
| `postgres` | localhost:5432                 | Databases `identity`, `tracker` and `chat`          |
| `rabbitmq` | localhost:5672, http://localhost:15672 | Events, and a page to look at them          |
| `identity`, `tracker`, `gateway`, `chat` | not reachable | Only the other containers talk to them |
| `agents`   | not reachable                  | The AI agents, once you gave them a key (below)     |
| `github`   | not reachable                  | Brings GitHub's messages here, once GitHub is connected |

| To...                          | Command                                       |
|--------------------------------|-----------------------------------------------|
| see what runs                  | `docker compose ps`                           |
| read the log of one service    | `docker compose logs -f tracker`              |
| stop, and keep the data        | `docker compose down`                         |
| start again with nothing       | `docker compose down -v`, then as above       |

## Each service stands alone

```bash
docker compose stop identity        # tasks and chat go on, only new logins must wait
docker compose up -d --wait identity

# One service cannot open the database of another. This must FAIL with "permission denied":
docker compose exec postgres psql -U tracker_svc -d identity -c "select 1;"
```

## Work on the code

Start only what the services need, and run the services by hand as their READMEs say. Stop
the containers of the services first, because both want the same data.

```bash
docker compose down
docker compose up -d --wait postgres rabbitmq
```

## Connect GitHub

Once, from `tracker/`: `go run ./cmd/github-setup`. It opens a page with one button, and writes the lines
`GITHUB_...` into `deploy/.env` and the App's key into `deploy/keys/`. Git ignores both.

## Switch on the AI agents

1. Make a free key at https://aistudio.google.com/apikey (Google Gemini).
2. In `deploy/.env`, set `AI_API_KEY` to that key, and `AGENT_TOKEN` to 64 random characters
   (`.env.example` shows how to make them).
3. `docker compose up -d --wait`, then `docker compose logs agents` says "The agents are ready".

They now work by themselves: triage for every new task, and each morning after 9:00 the standup and the
nudges. To see one right away:

```bash
docker compose exec agents python -m forge_agents standup CHK
docker compose exec agents python -m forge_agents nudge CHK
docker compose exec agents python -m forge_agents triage CHK-3
```

Mentors see every step of a run on the page "AI agents" of a project. An admin switches the agents
off under "People", by deactivating "Forge AI". `ai/README.md` says what each agent does, and how to
use another AI service.

## Change a password, or add the database of a new service

`postgres/init/` runs only on the first start. Afterwards, change `.env` and run the script by
hand. It keeps the data:

```bash
docker compose up -d --wait postgres
docker compose exec postgres bash /docker-entrypoint-initdb.d/01-create-databases.sh
docker compose up -d --wait
```

## On a server with a domain

Add these lines to `.env`. Caddy then gets an https certificate by itself.

```bash
FORGE_ADDRESS=forge.example.org
FORGE_PORT=80
FORGE_HTTPS_PORT=443
COOKIE_SECURE=true
```

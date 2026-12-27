# deploy

Local infrastructure for IMG Forge: one PostgreSQL server (a separate database and user per
service) and RabbitMQ. Services are added to `docker-compose.yml` as they are built.

| Container  | Port  | What it is                                     |
|------------|-------|------------------------------------------------|
| `postgres` | 5432  | Databases `identity` and `tracker`             |
| `rabbitmq` | 5672  | Event bus (AMQP)                               |
| `rabbitmq` | 15672 | RabbitMQ web UI: http://localhost:15672        |

## Run

```bash
cd deploy
cp .env.example .env        # then edit the passwords
docker compose up -d
docker compose ps           # wait until both say (healthy)
```

## Check the databases

```bash
docker compose exec postgres psql -U identity_svc -d identity -c "select current_user, current_database();"
docker compose exec postgres psql -U tracker_svc  -d tracker  -c "select current_user, current_database();"
# Isolation check - this one must FAIL with "permission denied":
docker compose exec postgres psql -U tracker_svc  -d identity -c "select 1;"
```

## Connect GitHub

Once, from `tracker/`: `go run ./cmd/github-setup`. It opens a page with one button, and writes the lines
`GITHUB_...` into `deploy/.env` and the App's key into `deploy/github-app.pem`. Git ignores both files.

## Reset everything

`postgres/init/` runs only on the first start. After changing it or the passwords, wipe the data:

```bash
docker compose down -v
docker compose up -d
```

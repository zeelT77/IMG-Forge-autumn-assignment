# gateway (TypeScript)

The single public door. Browsers speak REST and JSON to the gateway, and the gateway speaks
gRPC to Identity and Tracker. It has no database.

```
src/main.ts        starts the server
src/app.ts         puts the parts together
src/auth.ts        the login cookie, and checking its token
src/errors.ts      turns gRPC errors into web errors
src/convert.ts     turns gRPC messages into JSON
src/services.ts    the gRPC clients
src/routes/        the addresses, by subject
examples/demo.ts   uses the gateway the way a browser does
test/              runs without Docker and without the other services
```

## Set up (from `gateway/`)

```bash
npm ci              # once
npm run generate    # once, and again when a contract changes
```

## Run

Start Postgres, Identity and Tracker first.

```bash
npm start           # http://127.0.0.1:8080
npm run dev         # the same, and restarts when you save a file
npm run demo        # in another terminal
npm test
npm run check       # type errors
```

## Addresses

All of them start with `/api`. Everything except login and logout needs the login cookie.

| Address | What it does |
|---|---|
| `POST /login`, `POST /logout`, `GET /me` | Session |
| `GET, POST /tokens`, `DELETE /tokens/:id` | Personal access tokens |
| `GET, POST /projects` | Projects |
| `GET, POST /projects/:key/members` | People in a project |
| `GET, POST /projects/:key/tasks` | Tasks. Filters: `state`, `priority`, `assignee`, `cursor` |
| `GET /my-tasks`, `GET /search?q=` | Tasks from every project |
| `GET, PATCH /tasks/:task` | One task, with comments and timeline |
| `POST /tasks/:task/handoff`, `/submit`, `/approve`, `/comments` | Working on a task |

- Changes to a task need `expectedVersion`. If someone else was faster, the answer is
  `409 changed_by_someone_else`.
- Errors look like `{ "error": { "code": "not_found", "message": "..." } }`.
- Every answer has an `x-correlation-id` header. The same ID is in the logs of every service.

## Settings

| Variable | Default |
|---|---|
| `GATEWAY_HOST`, `GATEWAY_PORT` | `127.0.0.1`, `8080` |
| `IDENTITY_TARGET` | `127.0.0.1:50051` |
| `TRACKER_TARGET` | `127.0.0.1:50052` |
| `COOKIE_SECURE` | `false`. Set to `true` when served over https |

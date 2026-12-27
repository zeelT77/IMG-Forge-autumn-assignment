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
tunnel.ts          brings GitHub's messages to your computer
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
npm run github      # in another terminal, if GitHub is connected (see tracker/README.md)
npm test
npm run check       # type errors
```

## Addresses

All of them start with `/api`. Everything except login and logout needs the login cookie.

| Address | What it does |
|---|---|
| `POST /login`, `POST /logout` | Session |
| `GET, PATCH /me`, `POST /me/password` | Your profile |
| `GET /me/progress` | Your points, level, streak and badges |
| `GET /notifications`, `POST /notifications/read` | Your inbox |
| `GET, POST /reminders`, `PATCH, DELETE /reminders/:id` | Your own reminders |
| `GET, POST /tokens`, `DELETE /tokens/:id` | Personal access tokens |
| `GET /members`, `PATCH /members/:id` | Everyone in Forge |
| `GET /members/:id` | One person: profile (Identity) and the projects you share (Tracker) |
| `GET, POST /projects`, `GET, PATCH /projects/:key` | Projects, with labels and milestones |
| `GET, POST /projects/:key/members`, `DELETE /projects/:key/members/:id?role=` | People in a project |
| `POST /projects/:key/labels`, `DELETE /projects/:key/labels/:id` | Labels |
| `POST /projects/:key/milestones`, `PUT, DELETE /projects/:key/milestones/:id` | Milestones |
| `GET /projects/:key/team` | What the team finished lately |
| `GET, POST /projects/:key/tasks` | Tasks. Filters: `state`, `priority`, `assignee`, `cursor` |
| `GET /my-tasks`, `GET /search?q=` | Tasks from every project |
| `GET, PATCH /tasks/:task` | One task, with everything on its page |
| `POST /tasks/:task/handoff`, `/submit`, `/approve`, `/request-changes`, `/comments` | Working on a task |
| `POST /tasks/:task/checklist`, `PATCH, DELETE /tasks/:task/checklist/:item` | Checklist |
| `POST /tasks/:task/blockers`, `DELETE /tasks/:task/blockers/:blocker` | Tasks that must be finished first |

GitHub uses one more address, `POST /webhooks/github`. It has no login. Tracker checks its signature.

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

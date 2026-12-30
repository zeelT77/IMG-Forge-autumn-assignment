# chat

Live conversations: one room for each project, one thread for each task, and direct messages between two people.
Written in TypeScript, with its own database `chat`.

```
src/main.ts        starts everything
src/server.ts      the WebSocket server: login, heartbeat, answers
src/protocol.ts    what the browser and Chat say to each other
src/rooms.ts       one function for each request: rooms, open, history, send, read, typing
src/online.ts      who is connected right now
src/access.ts      asks Tracker who is in a project
src/people.ts      names and photos from Identity, only in memory
src/store.ts       rooms, messages, mentions and read marks in PostgreSQL
src/migrations/    the tables, created when Chat starts
examples/seed.ts   sample messages
```

## Run

Needs the database `chat` (see `deploy/README.md`), Identity and Tracker.

```bash
npm ci
npm run generate    # types from the contracts, needs buf
npm start           # ws://127.0.0.1:8081/api/chat
npm run seed        # sample messages, after the samples of Identity and Tracker
npm test            # needs only the database
```

## How it works

1. The website opens **one** WebSocket. The browser sends the login cookie with it, and Chat checks the token
   itself with Identity's public key. The connection ends together with the login.
2. A message is saved first, and then sent to everyone who is connected and may see the room.
3. If a connection breaks, the website connects again and asks for what it missed. Every message has an ID from
   the browser, so sending it again never makes a second copy.
4. Chat stores only the **IDs** of people. Names and photos come from Identity and are kept in memory. Events
   from RabbitMQ (`member.*`) bring changes.

Who may see what:

| Room | Who |
|---|---|
| Project, for example `CHK` | Its members, and admins |
| Task, for example `CHK-142` | The same people. Those whose task it is, who write, or who are mentioned also see it as unread |
| Direct | Only the two people. Not even an admin |

Chat has no rights of its own. It asks Tracker with the token of the person who is chatting, and remembers the
answer for 30 seconds.

## When another service is off

| Off | What happens |
|---|---|
| Identity | Everything goes on. A name that Chat has not seen yet stays empty until Identity is back |
| Tracker | Direct messages go on, and also the projects that Chat asked about before |
| RabbitMQ | Everything goes on. A new name arrives later |
| Chat | The rest of Forge goes on. The website keeps an unsent message and offers to send it again |

Who is online is kept in memory, so only one Chat process can run at a time.

## Settings

| Variable | Default |
|---|---|
| `CHAT_DB_PASSWORD` | read from `deploy/.env` |
| `CHAT_DB_HOST`, `CHAT_DB_PORT`, `CHAT_DB_NAME`, `CHAT_DB_USER` | `127.0.0.1`, `5432`, `chat`, `chat_svc` |
| `CHAT_HOST`, `CHAT_PORT` | `127.0.0.1`, `8081` |
| `IDENTITY_TARGET`, `TRACKER_TARGET` | `127.0.0.1:50051`, `127.0.0.1:50052` |
| `RABBITMQ_HOST`, `RABBITMQ_PORT`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD` | as in the other services |
| `CHAT_ORIGINS` | not set: only pages from the same address may connect |

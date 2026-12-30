import pino from "pino";

import { databaseConfig, rabbitConfig } from "./config.ts";
import { People } from "./people.ts";
import { makeServer } from "./server.ts";
import { connectServices } from "./services.ts";
import { Store } from "./store.ts";

const log = pino({ level: process.env.LOG_LEVEL ?? "info" });
const store = await Store.open(databaseConfig());
const services = connectServices();
const people = new People(services.identity, log);
const server = makeServer({ store, services, people, log });

const stopping = new AbortController();
const listening = people.listen(rabbitConfig(), stopping.signal);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    stopping.abort();
    await server.close();
    await listening;
    await store.close();
  });
}

const host = process.env.CHAT_HOST ?? "127.0.0.1";
const port = Number(process.env.CHAT_PORT ?? 8081);
server.http.listen(port, host, () => log.info(`chat listening at ws://${host}:${port}/api/chat`));

import { buildApp } from "./app.ts";
import { connectServices } from "./services.ts";

const app = await buildApp(connectServices(), { level: process.env.LOG_LEVEL ?? "info" });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void app.close());
}

await app.listen({
  host: process.env.GATEWAY_HOST ?? "127.0.0.1",
  port: Number(process.env.GATEWAY_PORT ?? 8080),
});

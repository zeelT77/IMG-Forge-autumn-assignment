// Settings come from the environment. Locally, the passwords are in deploy/.env.

import { fileURLToPath } from "node:url";
import type { PoolConfig } from "pg";

try {
  process.loadEnvFile(fileURLToPath(new URL("../../deploy/.env", import.meta.url)));
} catch {
  // On a server the variables are set in another way.
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set, check deploy/.env`);
  return value;
}

export const databaseConfig = (): PoolConfig => ({
  host: process.env.CHAT_DB_HOST ?? "127.0.0.1",
  port: Number(process.env.CHAT_DB_PORT ?? 5432),
  database: process.env.CHAT_DB_NAME ?? "chat",
  user: process.env.CHAT_DB_USER ?? "chat_svc",
  password: required("CHAT_DB_PASSWORD"),
  max: 10,
});

export const rabbitConfig = () => ({
  hostname: process.env.RABBITMQ_HOST ?? "127.0.0.1",
  port: Number(process.env.RABBITMQ_PORT ?? 5672),
  username: process.env.RABBITMQ_USER ?? "forge",
  password: required("RABBITMQ_PASSWORD"),
});

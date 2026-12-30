// Puts the gateway together. main.ts starts it; the tests use it without a network.

import { randomUUID } from "node:crypto";

import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyServerOptions, LogController } from "fastify";

import { requireLogin, TokenChecker } from "./auth.ts";
import { errorHandler, HttpError } from "./errors.ts";
import { githubRoutes } from "./routes/github.ts";
import { progressRoutes } from "./routes/progress.ts";
import { reminderRoutes } from "./routes/reminders.ts";
import { projectRoutes } from "./routes/projects.ts";
import { publicRoutes, sessionRoutes } from "./routes/session.ts";
import { taskRoutes } from "./routes/tasks.ts";
import type { Services } from "./services.ts";

export async function buildApp(services: Services, logger: FastifyServerOptions["logger"] = false) {
  const app = Fastify({
    logger,
    // Behind the website's door, the sender's address is in a header. Without the
    // door, nobody may choose their own address, or the login limit would be useless.
    trustProxy: process.env.GATEWAY_BEHIND_PROXY === "true" && ((_address, hop) => hop === 0),
    // Each request gets a new ID, which travels with it through every service.
    genReqId: () => randomUUID(),
    // We write one line for each request ourselves, below.
    logController: new LogController({ requestIdLogLabel: "correlation_id", disableRequestLogging: true }),
  });

  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(() => {
    throw new HttpError(404, "not_found", "There is nothing at this address.");
  });
  app.decorateRequest("caller", null);
  app.addHook("onRequest", async (request, reply) => {
    reply.header("x-correlation-id", request.id);
  });
  app.addHook("onResponse", async (request, reply) => {
    const ms = Math.round(reply.elapsedTime);
    request.log.info({ status: reply.statusCode, ms }, `${request.method} ${request.url}`);
  });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });

  app.get("/health", async () => ({ status: "ok" }));

  await app.register(githubRoutes(services));
  await app.register(publicRoutes(services), { prefix: "/api" });
  await app.register(
    async (api) => {
      api.addHook("onRequest", requireLogin(new TokenChecker(services.identity)));
      await api.register(sessionRoutes(services));
      await api.register(projectRoutes(services));
      await api.register(taskRoutes(services));
      await api.register(progressRoutes(services));
      await api.register(reminderRoutes(services));
    },
    { prefix: "/api" },
  );
  return app;
}

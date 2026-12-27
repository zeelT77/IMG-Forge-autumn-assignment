// The address that GitHub sends its messages to (webhooks). GitHub has no login
// cookie. It signs each message instead, and Tracker, which knows the secret,
// checks that. The gateway only passes the message on, exactly as it came.

import type { FastifyPluginAsync } from "fastify";

import type { Services } from "../services.ts";

export const githubRoutes =
  ({ tracker }: Services): FastifyPluginAsync =>
  async (app) => {
    // The signature is about the exact bytes, so this address does not read the JSON.
    app.addContentTypeParser("application/json", { parseAs: "buffer" }, (_request, body, done) => done(null, body));

    app.post("/webhooks/github", { bodyLimit: 3 * 1024 * 1024 }, async (request, reply) => {
      const header = (name: string) => String(request.headers[name] ?? "");
      await tracker.receiveGithubEvent(
        {
          event: header("x-github-event"),
          deliveryId: header("x-github-delivery"),
          signature: header("x-hub-signature-256"),
          body: request.body instanceof Buffer ? new Uint8Array(request.body) : undefined,
        },
        { headers: { "x-correlation-id": request.id } },
      );
      return reply.status(204).send();
    });
  };

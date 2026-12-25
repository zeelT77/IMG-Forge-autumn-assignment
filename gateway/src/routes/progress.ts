// The caller's own notifications and progress.

import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import Type from "typebox";

import { asCaller } from "../auth.ts";
import * as convert from "../convert.ts";
import type { Services } from "../services.ts";

export const progressRoutes =
  ({ tracker }: Services): FastifyPluginAsyncTypebox =>
  async (app) => {
    app.get("/me/progress", async (request) => {
      const { progress } = await tracker.getMyProgress({}, asCaller(request));
      return { progress: convert.progress(progress) };
    });

    app.get("/notifications", async (request) => {
      const { notifications, unread } = await tracker.listNotifications({}, asCaller(request));
      return { notifications: notifications.map(convert.notification), unread };
    });

    app.post(
      "/notifications/read",
      {
        schema: {
          // "all" has to be said on purpose. An empty list would mean the same
          // to Tracker, and that is easy to send by mistake.
          body: Type.Union([
            Type.Object({ all: Type.Literal(true) }),
            Type.Object({ ids: Type.Array(Type.String(), { minItems: 1 }) }),
          ]),
        },
      },
      async (request, reply) => {
        const notificationIds = "ids" in request.body ? request.body.ids : [];
        await tracker.markNotificationsRead({ notificationIds }, asCaller(request));
        return reply.status(204).send();
      },
    );
  };

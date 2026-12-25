// The caller's own reminders.

import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import Type from "typebox";

import { asCaller } from "../auth.ts";
import * as convert from "../convert.ts";
import { HttpError } from "../errors.ts";
import type { Services } from "../services.ts";

const Id = Type.Object({ id: Type.String() });

/** Reads "2026-12-30T04:30:00Z". Without a time zone we would have to guess, so that is refused. */
function toTimestamp(text: string) {
  const date = new Date(text);
  if (!/(Z|[+-]\d\d:\d\d)$/.test(text) || Number.isNaN(date.getTime())) {
    throw new HttpError(400, "invalid", "write the time like 2026-12-30T04:30:00Z");
  }
  return timestampFromDate(date);
}

export const reminderRoutes =
  ({ tracker }: Services): FastifyPluginAsyncTypebox =>
  async (app) => {
    app.get("/reminders", async (request) => {
      const { reminders } = await tracker.listReminders({}, asCaller(request));
      return { reminders: reminders.map(convert.reminder) };
    });

    app.post(
      "/reminders",
      { schema: { body: Type.Object({ text: Type.String(), remindAt: Type.String() }) } },
      async (request, reply) => {
        const { text, remindAt } = request.body;
        const { reminder } = await tracker.createReminder(
          { text, remindAt: toTimestamp(remindAt) },
          asCaller(request),
        );
        return reply.status(201).send({ reminder: convert.reminder(reminder) });
      },
    );

    app.patch(
      "/reminders/:id",
      {
        schema: {
          params: Id,
          body: Type.Object({
            text: Type.Optional(Type.String()),
            remindAt: Type.Optional(Type.String()),
            done: Type.Optional(Type.Boolean()),
          }),
        },
      },
      async (request) => {
        const { remindAt, ...rest } = request.body;
        const { reminder } = await tracker.updateReminder(
          { ...rest, reminderId: request.params.id, remindAt: remindAt === undefined ? undefined : toTimestamp(remindAt) },
          asCaller(request),
        );
        return { reminder: convert.reminder(reminder) };
      },
    );

    app.delete("/reminders/:id", { schema: { params: Id } }, async (request, reply) => {
      await tracker.deleteReminder({ reminderId: request.params.id }, asCaller(request));
      return reply.status(204).send();
    });
  };

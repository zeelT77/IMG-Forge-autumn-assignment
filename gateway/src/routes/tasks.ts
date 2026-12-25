// Tasks and everything on them: comments, checklists and dependencies.

import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import Type from "typebox";

import { asCaller } from "../auth.ts";
import * as convert from "../convert.ts";
import type { Services } from "../services.ts";

const { priorities, states, types, visibilities } = convert;

const ProjectKey = Type.Object({ key: Type.String() });
const TaskKey = Type.Object({ task: Type.String() });
const State = Type.Enum(states.all);
const Priority = Type.Enum(priorities.all);
const TaskType = Type.Enum(types.all);

// Every change must say which version of the task it is based on. Then nobody
// can overwrite someone else's work without noticing.
const ExpectedVersion = Type.Integer({ minimum: 1 });

// An empty text, or 0 for the estimate, removes the value.
const Plan = {
  dueDate: Type.Optional(Type.String()),
  estimate: Type.Optional(Type.Integer({ minimum: 0 })),
  milestoneId: Type.Optional(Type.String()),
  labelIds: Type.Optional(Type.Array(Type.String())),
};

export const taskRoutes =
  ({ tracker }: Services): FastifyPluginAsyncTypebox =>
  async (app) => {
    // ---- Reading ----

    app.get(
      "/projects/:key/tasks",
      {
        schema: {
          params: ProjectKey,
          querystring: Type.Object({
            state: Type.Optional(State),
            priority: Type.Optional(Priority),
            assignee: Type.Optional(Type.String()),
            cursor: Type.Optional(Type.String()),
          }),
        },
      },
      async (request) => {
        const { state, priority, assignee, cursor } = request.query;
        const { tasks, nextPageToken } = await tracker.listTasks(
          {
            projectKey: request.params.key,
            state: states.toEnum(state),
            priority: priorities.toEnum(priority),
            assigneeId: assignee,
            pageToken: cursor,
            pageSize: 100,
          },
          asCaller(request),
        );
        return { tasks: tasks.map(convert.task), nextCursor: nextPageToken || null };
      },
    );

    app.get("/my-tasks", async (request) => {
      const { tasks, toReview } = await tracker.listMyTasks({}, asCaller(request));
      return { tasks: tasks.map(convert.task), toReview: toReview.map(convert.task) };
    });

    app.get(
      "/search",
      { schema: { querystring: Type.Object({ q: Type.String(), project: Type.Optional(Type.String()) }) } },
      async (request) => {
        const { q, project } = request.query;
        const { tasks } = await tracker.searchTasks({ query: q, projectKey: project }, asCaller(request));
        return { tasks: tasks.map(convert.task) };
      },
    );

    // Chat will add who is online here. That is why this is the gateway's job:
    // one screen, answered from more than one service.
    app.get("/tasks/:task", { schema: { params: TaskKey } }, async (request) => {
      const response = await tracker.getTask({ task: request.params.task }, asCaller(request));
      return {
        task: convert.task(response.task),
        comments: response.comments.map(convert.comment),
        timeline: response.timeline.map(convert.activity),
        checklist: response.checklist.map(convert.checklistItem),
        blockedBy: response.blockedBy.map(convert.task),
        blocks: response.blocks.map(convert.task),
      };
    });

    // ---- Changing ----

    app.post(
      "/projects/:key/tasks",
      {
        schema: {
          params: ProjectKey,
          body: Type.Object({
            title: Type.String(),
            description: Type.Optional(Type.String()),
            acceptanceCriteria: Type.Optional(Type.String()),
            priority: Type.Optional(Priority),
            type: Type.Optional(TaskType),
            ...Plan,
          }),
        },
      },
      async (request, reply) => {
        const { priority, type, ...text } = request.body;
        const { task } = await tracker.createTask(
          {
            ...text,
            projectKey: request.params.key,
            priority: priorities.toEnum(priority),
            type: types.toEnum(type),
          },
          asCaller(request),
        );
        return reply.status(201).send({ task: convert.task(task) });
      },
    );

    app.patch(
      "/tasks/:task",
      {
        schema: {
          params: TaskKey,
          body: Type.Object({
            expectedVersion: ExpectedVersion,
            title: Type.Optional(Type.String()),
            description: Type.Optional(Type.String()),
            acceptanceCriteria: Type.Optional(Type.String()),
            state: Type.Optional(State),
            priority: Type.Optional(Priority),
            type: Type.Optional(TaskType),
            reviewerId: Type.Optional(Type.String()),
            ...Plan,
          }),
        },
      },
      async (request) => {
        const { state, priority, type, labelIds, ...rest } = request.body;
        const { task } = await tracker.updateTask(
          {
            ...rest,
            task: request.params.task,
            state: states.toEnum(state),
            priority: priorities.toEnum(priority),
            type: types.toEnum(type),
            labels: labelIds && { labelIds },
          },
          asCaller(request),
        );
        return { task: convert.task(task) };
      },
    );

    app.post(
      "/tasks/:task/handoff",
      {
        schema: {
          params: TaskKey,
          body: Type.Object({
            expectedVersion: ExpectedVersion,
            assigneeId: Type.String(),
            note: Type.Optional(Type.String()),
          }),
        },
      },
      async (request) => {
        const { task } = await tracker.handoffTask(
          { ...request.body, task: request.params.task },
          asCaller(request),
        );
        return { task: convert.task(task) };
      },
    );

    const OnlyVersion = Type.Object({ expectedVersion: ExpectedVersion });

    app.post("/tasks/:task/submit", { schema: { params: TaskKey, body: OnlyVersion } }, async (request) => {
      const { task } = await tracker.submitForReview(
        { ...request.body, task: request.params.task },
        asCaller(request),
      );
      return { task: convert.task(task) };
    });

    const Decision = Type.Object({ expectedVersion: ExpectedVersion, note: Type.Optional(Type.String()) });

    app.post("/tasks/:task/approve", { schema: { params: TaskKey, body: Decision } }, async (request) => {
      const { task } = await tracker.approveTask(
        { ...request.body, task: request.params.task },
        asCaller(request),
      );
      return { task: convert.task(task) };
    });

    app.post("/tasks/:task/request-changes", { schema: { params: TaskKey, body: Decision } }, async (request) => {
      const { task } = await tracker.requestChanges(
        { ...request.body, task: request.params.task },
        asCaller(request),
      );
      return { task: convert.task(task) };
    });

    app.post(
      "/tasks/:task/comments",
      {
        schema: {
          params: TaskKey,
          body: Type.Object({
            body: Type.String(),
            visibility: Type.Optional(Type.Enum(visibilities.all)),
            mentionedMemberIds: Type.Optional(Type.Array(Type.String())),
          }),
        },
      },
      async (request, reply) => {
        const { visibility, ...rest } = request.body;
        const { comment } = await tracker.addComment(
          { ...rest, task: request.params.task, visibility: visibilities.toEnum(visibility) },
          asCaller(request),
        );
        return reply.status(201).send({ comment: convert.comment(comment) });
      },
    );

    // ---- Checklist and dependencies ----

    const TaskAndItem = Type.Object({ task: Type.String(), item: Type.String() });

    app.post(
      "/tasks/:task/checklist",
      { schema: { params: TaskKey, body: Type.Object({ text: Type.String() }) } },
      async (request, reply) => {
        const { item } = await tracker.addChecklistItem(
          { task: request.params.task, text: request.body.text },
          asCaller(request),
        );
        return reply.status(201).send({ item: convert.checklistItem(item) });
      },
    );

    app.patch(
      "/tasks/:task/checklist/:item",
      {
        schema: {
          params: TaskAndItem,
          body: Type.Object({ text: Type.Optional(Type.String()), done: Type.Optional(Type.Boolean()) }),
        },
      },
      async (request) => {
        const { task, item: itemId } = request.params;
        const { item } = await tracker.updateChecklistItem({ ...request.body, task, itemId }, asCaller(request));
        return { item: convert.checklistItem(item) };
      },
    );

    app.delete("/tasks/:task/checklist/:item", { schema: { params: TaskAndItem } }, async (request, reply) => {
      const { task, item } = request.params;
      await tracker.removeChecklistItem({ task, itemId: item }, asCaller(request));
      return reply.status(204).send();
    });

    app.post(
      "/tasks/:task/blockers",
      { schema: { params: TaskKey, body: Type.Object({ blockedBy: Type.String() }) } },
      async (request, reply) => {
        await tracker.addBlocker({ ...request.body, task: request.params.task }, asCaller(request));
        return reply.status(204).send();
      },
    );

    app.delete(
      "/tasks/:task/blockers/:blocker",
      { schema: { params: Type.Object({ task: Type.String(), blocker: Type.String() }) } },
      async (request, reply) => {
        const { task, blocker } = request.params;
        await tracker.removeBlocker({ task, blockedBy: blocker }, asCaller(request));
        return reply.status(204).send();
      },
    );
  };

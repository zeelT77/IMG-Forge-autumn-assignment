import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import Type from "typebox";

import { asCaller } from "../auth.ts";
import * as convert from "../convert.ts";
import type { Services } from "../services.ts";

const Key = Type.Object({ key: Type.String() });

export const projectRoutes =
  ({ tracker }: Services): FastifyPluginAsyncTypebox =>
  async (app) => {
    app.get("/projects", async (request) => {
      const { projects } = await tracker.listProjects({}, asCaller(request));
      return { projects: projects.map(convert.project) };
    });

    app.post(
      "/projects",
      {
        schema: {
          body: Type.Object({
            key: Type.String(),
            name: Type.String(),
            description: Type.Optional(Type.String()),
            githubRepo: Type.Optional(Type.String()),
            leadId: Type.String(),
          }),
        },
      },
      async (request, reply) => {
        const { project } = await tracker.createProject(request.body, asCaller(request));
        if (!project) throw new Error("Tracker sent no project");
        return reply.status(201).send({ project: convert.project(project) });
      },
    );

    app.get("/projects/:key/members", { schema: { params: Key } }, async (request) => {
      const { members } = await tracker.listProjectMembers({ projectKey: request.params.key }, asCaller(request));
      return { members: members.map(convert.projectMember) };
    });

    app.post(
      "/projects/:key/members",
      {
        schema: {
          params: Key,
          body: Type.Object({ memberId: Type.String(), role: Type.Enum(convert.roles.all) }),
        },
      },
      async (request, reply) => {
        const { memberId, role } = request.body;
        const { member } = await tracker.addProjectMember(
          { projectKey: request.params.key, memberId, role: convert.roles.toEnum(role) },
          asCaller(request),
        );
        return reply.status(201).send({ member: convert.person(member) });
      },
    );
  };

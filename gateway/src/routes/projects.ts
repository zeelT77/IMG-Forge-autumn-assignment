// Projects and the people in them, labels and milestones.

import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import Type from "typebox";

import { asCaller } from "../auth.ts";
import * as convert from "../convert.ts";
import type { Services } from "../services.ts";

const Key = Type.Object({ key: Type.String() });
const KeyAndId = Type.Object({ key: Type.String(), id: Type.String() });
const MilestoneBody = Type.Object({ name: Type.String(), dueDate: Type.Optional(Type.String()) });

export const projectRoutes =
  ({ identity, tracker }: Services): FastifyPluginAsyncTypebox =>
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
        return reply.status(201).send({ project: convert.project(project) });
      },
    );

    app.get("/projects/:key", { schema: { params: Key } }, async (request) => {
      const response = await tracker.getProject({ projectKey: request.params.key }, asCaller(request));
      return {
        project: convert.project(response.project),
        labels: response.labels.map(convert.label),
        milestones: response.milestones.map(convert.milestone),
      };
    });

    app.patch(
      "/projects/:key",
      {
        schema: {
          params: Key,
          body: Type.Object({
            name: Type.Optional(Type.String()),
            description: Type.Optional(Type.String()),
            githubRepo: Type.Optional(Type.String()),
            leadId: Type.Optional(Type.String()),
            status: Type.Optional(Type.Enum(convert.projectStatuses.all)),
          }),
        },
      },
      async (request) => {
        const { status, ...rest } = request.body;
        const { project } = await tracker.updateProject(
          { ...rest, projectKey: request.params.key, status: convert.projectStatuses.toEnum(status) },
          asCaller(request),
        );
        return { project: convert.project(project) };
      },
    );

    app.get("/projects/:key/team", { schema: { params: Key } }, async (request) => {
      return convert.teamProgress(
        await tracker.getTeamProgress({ projectKey: request.params.key }, asCaller(request)),
      );
    });

    // What the AI agents did here. Tracker shows it only to mentors and admins.
    app.get("/projects/:key/agents", { schema: { params: Key } }, async (request) => {
      const { runs } = await tracker.listAgentRuns({ projectKey: request.params.key }, asCaller(request));
      return { runs: runs.map(convert.agentRun) };
    });

    // ---- People ----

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

    app.delete(
      "/projects/:key/members/:id",
      {
        schema: { params: KeyAndId, querystring: Type.Object({ role: Type.Enum(convert.roles.all) }) },
      },
      async (request, reply) => {
        const { key, id } = request.params;
        const role = convert.roles.toEnum(request.query.role);
        await tracker.removeProjectMember({ projectKey: key, memberId: id, role }, asCaller(request));
        return reply.status(204).send();
      },
    );

    app.get("/members", async (request) => {
      const { members } = await identity.listMembers({}, asCaller(request));
      return { members: members.map(convert.member) };
    });

    // One person, put together from two services. While Identity is down, the
    // parts that Tracker knows are still there.
    app.get("/members/:id", { schema: { params: Type.Object({ id: Type.String() }) } }, async (request) => {
      const memberId = request.params.id;
      const [known, about] = await Promise.all([
        tracker.getPerson({ memberId }, asCaller(request)),
        identity.getMember({ memberId }, asCaller(request)).catch((error) => {
          request.log.warn({ error: String(error) }, "showing a person without Identity");
          return { member: undefined };
        }),
      ]);
      return {
        person: {
          ...convert.person(known.person),
          bio: about.member?.bio ?? "",
          githubUsername: about.member?.githubUsername || null,
          isAdmin: about.member?.platformRoles.includes("admin") ?? false,
        },
        projects: known.projects.map((p) => ({
          key: p.projectKey,
          name: p.projectName,
          roles: p.roles.map(convert.roles.toWord),
        })),
      };
    });

    app.patch(
      "/members/:id",
      {
        schema: {
          params: Type.Object({ id: Type.String() }),
          body: Type.Object({ status: Type.Enum(convert.memberStatuses.all) }),
        },
      },
      async (request) => {
        const { member } = await identity.setMemberStatus(
          { memberId: request.params.id, status: convert.memberStatuses.toEnum(request.body.status) },
          asCaller(request),
        );
        return { member: convert.member(member) };
      },
    );

    // ---- Labels and milestones ----

    app.post(
      "/projects/:key/labels",
      { schema: { params: Key, body: Type.Object({ name: Type.String(), color: Type.String() }) } },
      async (request, reply) => {
        const { label } = await tracker.createLabel(
          { ...request.body, projectKey: request.params.key },
          asCaller(request),
        );
        return reply.status(201).send({ label: convert.label(label) });
      },
    );

    app.delete("/projects/:key/labels/:id", { schema: { params: KeyAndId } }, async (request, reply) => {
      const { key, id } = request.params;
      await tracker.deleteLabel({ projectKey: key, labelId: id }, asCaller(request));
      return reply.status(204).send();
    });

    app.post(
      "/projects/:key/milestones",
      { schema: { params: Key, body: MilestoneBody } },
      async (request, reply) => {
        const { milestone } = await tracker.createMilestone(
          { ...request.body, projectKey: request.params.key },
          asCaller(request),
        );
        return reply.status(201).send({ milestone: convert.milestone(milestone) });
      },
    );

    app.put(
      "/projects/:key/milestones/:id",
      { schema: { params: KeyAndId, body: MilestoneBody } },
      async (request) => {
        const { key, id } = request.params;
        const { milestone } = await tracker.updateMilestone(
          { ...request.body, projectKey: key, milestoneId: id },
          asCaller(request),
        );
        return { milestone: convert.milestone(milestone) };
      },
    );

    app.delete("/projects/:key/milestones/:id", { schema: { params: KeyAndId } }, async (request, reply) => {
      const { key, id } = request.params;
      await tracker.deleteMilestone({ projectKey: key, milestoneId: id }, asCaller(request));
      return reply.status(204).send();
    });
  };

// Logging in and out, and personal access tokens.

import { Code, ConnectError } from "@connectrpc/connect";
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import Type from "typebox";

import type { Member } from "../../gen/forge/identity/v1/member_pb.js";
import { asCaller, callerOf, clearSessionCookie, setSessionCookie } from "../auth.ts";
import * as convert from "../convert.ts";
import type { Services } from "../services.ts";

function me(member: Member) {
  return {
    id: member.memberId,
    name: member.displayName,
    avatarUrl: member.avatarUrl ?? null,
    isAdmin: member.platformRoles.includes("admin"),
  };
}

/** Routes that work without being logged in. */
export const publicRoutes =
  ({ identity }: Services): FastifyPluginAsyncTypebox =>
  async (app) => {
    app.post(
      "/login",
      {
        // Slows down anyone who tries many passwords.
        config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
        schema: { body: Type.Object({ email: Type.String(), password: Type.String() }) },
      },
      async (request, reply) => {
        const headers = { "x-correlation-id": request.id };
        const { session } = await identity.loginEmail(request.body, { headers });
        if (!session?.member) throw new Error("Identity sent no session");
        setSessionCookie(reply, session);
        return { member: me(session.member) };
      },
    );

    app.post("/logout", async (_request, reply) => {
      clearSessionCookie(reply);
      return reply.status(204).send();
    });
  };

export const sessionRoutes =
  ({ identity }: Services): FastifyPluginAsyncTypebox =>
  async (app) => {
    app.get("/me", async (request) => {
      const caller = callerOf(request);
      try {
        const { member } = await identity.getMember({ memberId: caller.memberId }, asCaller(request));
        if (!member) throw new Error("Identity sent no member");
        return { member: me(member) };
      } catch (error) {
        // While Identity is down people stay logged in. We know who they are
        // from their token, only their name is missing.
        if (error instanceof ConnectError && error.code === Code.Unavailable) {
          const isAdmin = caller.roles.includes("admin");
          return { member: { id: caller.memberId, name: null, avatarUrl: null, isAdmin } };
        }
        throw error;
      }
    });

    app.get("/tokens", async (request) => {
      const { tokens } = await identity.listPersonalAccessTokens({}, asCaller(request));
      return { tokens: tokens.map(convert.accessToken) };
    });

    app.post(
      "/tokens",
      {
        schema: {
          body: Type.Object({
            name: Type.String(),
            scopes: Type.Array(Type.String()),
            expiresInDays: Type.Optional(Type.Integer({ minimum: 1, maximum: 90 })),
          }),
        },
      },
      async (request, reply) => {
        const response = await identity.createPersonalAccessToken(request.body, asCaller(request));
        // The secret is shown only this once.
        return reply.status(201).send({ secret: response.secret, token: convert.accessToken(response.token) });
      },
    );

    app.delete(
      "/tokens/:id",
      { schema: { params: Type.Object({ id: Type.String() }) } },
      async (request, reply) => {
        await identity.revokePersonalAccessToken({ tokenId: request.params.id }, asCaller(request));
        return reply.status(204).send();
      },
    );
  };

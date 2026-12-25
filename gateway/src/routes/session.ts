// Logging in and out, your own profile, and personal access tokens.

import { Code, ConnectError } from "@connectrpc/connect";
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import Type from "typebox";

import { asCaller, callerOf, clearSessionCookie, setSessionCookie } from "../auth.ts";
import * as convert from "../convert.ts";
import type { Services } from "../services.ts";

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
        return { member: convert.member(session.member) };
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
        return { member: convert.member(member) };
      } catch (error) {
        // While Identity is down people stay logged in. We know who they are
        // from their token, only their name is missing.
        if (error instanceof ConnectError && error.code === Code.Unavailable) {
          const isAdmin = caller.roles.includes("admin");
          return { member: { id: caller.memberId, name: null, avatarUrl: null, isAdmin, status: "active", bio: "", githubUsername: null } };
        }
        throw error;
      }
    });

    app.patch(
      "/me",
      {
        schema: {
          body: Type.Object({
            name: Type.Optional(Type.String()),
            avatarUrl: Type.Optional(Type.String()),
            bio: Type.Optional(Type.String()),
            githubUsername: Type.Optional(Type.String()),
          }),
        },
      },
      async (request) => {
        const { name, ...rest } = request.body;
        const { member } = await identity.updateProfile({ ...rest, displayName: name }, asCaller(request));
        return { member: convert.member(member) };
      },
    );

    app.post(
      "/me/password",
      {
        // Like the login: nobody should be able to try many passwords.
        config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
        schema: { body: Type.Object({ currentPassword: Type.String(), newPassword: Type.String() }) },
      },
      async (request, reply) => {
        await identity.changePassword(request.body, asCaller(request));
        return reply.status(204).send();
      },
    );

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

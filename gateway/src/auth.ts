// Who is calling? The access token lives in a cookie that JavaScript in the
// page cannot read, so a script injected into the page cannot steal it.

import type { CallOptions } from "@connectrpc/connect";
import type { FastifyReply, FastifyRequest } from "fastify";
import { type CryptoKey, decodeProtectedHeader, importSPKI, jwtVerify } from "jose";

import type { Session } from "../gen/forge/identity/v1/identity_service_pb.js";
import { HttpError } from "./errors.ts";
import type { Services } from "./services.ts";

const COOKIE = "forge_token";
const ISSUER = "forge-identity";

export interface Caller {
  memberId: string;
  roles: string[];
  token: string;
}

declare module "fastify" {
  interface FastifyRequest {
    caller: Caller | null;
  }
}

/** Checks tokens with Identity's public keys, and asks for each key only once. */
export class TokenChecker {
  #identity: Services["identity"];
  #keys = new Map<string, CryptoKey>();

  constructor(identity: Services["identity"]) {
    this.#identity = identity;
  }

  async check(token: string, correlationId: string): Promise<Caller> {
    const key = await this.#key(readKeyId(token), correlationId);
    if (!key) throw loggedOut();
    try {
      const { payload } = await jwtVerify(token, key, {
        issuer: ISSUER,
        algorithms: ["EdDSA"],
        requiredClaims: ["sub", "exp"],
      });
      const roles = Array.isArray(payload.roles) ? payload.roles.map(String) : [];
      return { memberId: payload.sub!, roles, token };
    } catch {
      throw loggedOut();
    }
  }

  async #key(keyId: string, correlationId: string): Promise<CryptoKey | undefined> {
    if (!this.#keys.has(keyId)) {
      const headers = { "x-correlation-id": correlationId };
      const { keys } = await this.#identity.getSigningKeys({}, { headers });
      for (const key of keys) {
        this.#keys.set(key.keyId, await importSPKI(key.publicKeyPem, "EdDSA"));
      }
    }
    return this.#keys.get(keyId);
  }
}

function readKeyId(token: string): string {
  try {
    return decodeProtectedHeader(token).kid ?? "";
  } catch {
    throw loggedOut();
  }
}

function loggedOut(): HttpError {
  return new HttpError(401, "unauthenticated", "Log in to continue.");
}

/** Runs before every route that needs a login. */
export function requireLogin(checker: TokenChecker) {
  return async (request: FastifyRequest): Promise<void> => {
    const token = request.cookies[COOKIE];
    if (!token) throw loggedOut();
    request.caller = await checker.check(token, request.id);
  };
}

export function callerOf(request: FastifyRequest): Caller {
  if (!request.caller) throw loggedOut();
  return request.caller;
}

/** What we send along with every gRPC call: the caller's token, and the
 *  correlation ID that lets us follow one click through all the services. */
export function asCaller(request: FastifyRequest): CallOptions {
  return {
    headers: {
      authorization: `Bearer ${callerOf(request).token}`,
      "x-correlation-id": request.id,
    },
  };
}

const cookieOptions = {
  path: "/api",
  httpOnly: true,
  // Other websites cannot make the browser send this cookie.
  sameSite: "strict",
  // Browsers send secure cookies only over https, which we do not have locally.
  secure: process.env.COOKIE_SECURE === "true",
} as const;

export function setSessionCookie(reply: FastifyReply, session: Session): void {
  const expires = new Date(Number(session.accessTokenExpiresAt?.seconds ?? 0n) * 1000);
  reply.setCookie(COOKIE, session.accessToken, { ...cookieOptions, expires });
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(COOKIE, cookieOptions);
}

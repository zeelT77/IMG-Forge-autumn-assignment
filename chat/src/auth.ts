// Who is connecting? The browser sends the login cookie with the first request of
// a WebSocket, just like with every other request.

import { type CryptoKey, decodeProtectedHeader, importSPKI, jwtVerify } from "jose";

import type { Services } from "./services.ts";

const COOKIE = "forge_token";

export interface Caller {
  memberId: string;
  token: string;
  /** When the token ends, in milliseconds. */
  expiresAt: number;
}

export function tokenFrom(cookies: string | undefined): string | undefined {
  for (const cookie of cookies?.split(";") ?? []) {
    const [name, value] = cookie.trim().split("=", 2);
    if (name === COOKIE) return value;
  }
  return undefined;
}

/** Checks tokens with Identity's public keys, and asks for each key only once. */
export class TokenChecker {
  #identity: Services["identity"];
  #keys = new Map<string, CryptoKey>();

  constructor(identity: Services["identity"]) {
    this.#identity = identity;
  }

  /** Returns undefined for a wrong token. Throws only if Identity does not answer. */
  async check(token: string): Promise<Caller | undefined> {
    const key = await this.#key(token);
    if (!key) return undefined;
    try {
      const { payload } = await jwtVerify(token, key, {
        issuer: "forge-identity",
        algorithms: ["EdDSA"],
        requiredClaims: ["sub", "exp"],
      });
      // Chat is for people. A token for a program (it has scopes) does not work here.
      if (payload.kind !== "human" || payload.scopes) return undefined;
      return { memberId: payload.sub!, token, expiresAt: payload.exp! * 1000 };
    } catch {
      return undefined;
    }
  }

  async #key(token: string): Promise<CryptoKey | undefined> {
    let id: string;
    try {
      id = decodeProtectedHeader(token).kid ?? "";
    } catch {
      return undefined;
    }
    if (!this.#keys.has(id)) {
      const { keys } = await this.#identity.getSigningKeys({});
      for (const key of keys) this.#keys.set(key.keyId, await importSPKI(key.publicKeyPem, "EdDSA"));
    }
    return this.#keys.get(id);
  }
}

// The gRPC clients for the services that Chat asks.

import { type CallOptions, type Client, Code, ConnectError, createClient, type Transport } from "@connectrpc/connect";
import { createGrpcTransport } from "@connectrpc/connect-node";

import { IdentityService } from "../gen/forge/identity/v1/identity_service_pb.js";
import { TrackerService } from "../gen/forge/tracker/v1/tracker_service_pb.js";
import type { Caller } from "./auth.ts";

export interface Services {
  identity: Client<typeof IdentityService>;
  tracker: Client<typeof TrackerService>;
}

export const makeServices = (identity: Transport, tracker: Transport): Services => ({
  identity: createClient(IdentityService, identity),
  tracker: createClient(TrackerService, tracker),
});

export function connectServices(): Services {
  const transport = (target: string) => createGrpcTransport({ baseUrl: `http://${target}`, defaultTimeoutMs: 5_000 });
  return makeServices(
    transport(process.env.IDENTITY_TARGET ?? "127.0.0.1:50051"),
    transport(process.env.TRACKER_TARGET ?? "127.0.0.1:50052"),
  );
}

/** Chat has no rights of its own. It asks with the token of the person who is chatting. */
export const asCaller = (caller: Caller, correlationId: string): CallOptions => ({
  headers: { authorization: `Bearer ${caller.token}`, "x-correlation-id": correlationId },
});

/** The other service does not answer now. It may answer later. */
export const isDown = (error: unknown): boolean =>
  error instanceof ConnectError && (error.code === Code.Unavailable || error.code === Code.DeadlineExceeded);

// The gRPC clients for the services behind the gateway.

import { type Client, createClient, type Transport } from "@connectrpc/connect";
import { createGrpcTransport } from "@connectrpc/connect-node";

import { IdentityService } from "../gen/forge/identity/v1/identity_service_pb.js";
import { TrackerService } from "../gen/forge/tracker/v1/tracker_service_pb.js";

export interface Services {
  identity: Client<typeof IdentityService>;
  tracker: Client<typeof TrackerService>;
}

export function makeServices(identity: Transport, tracker: Transport): Services {
  return {
    identity: createClient(IdentityService, identity),
    tracker: createClient(TrackerService, tracker),
  };
}

export function connectServices(): Services {
  const transport = (target: string) =>
    createGrpcTransport({ baseUrl: `http://${target}`, defaultTimeoutMs: 10_000 });
  return makeServices(
    transport(process.env.IDENTITY_TARGET ?? "127.0.0.1:50051"),
    transport(process.env.TRACKER_TARGET ?? "127.0.0.1:50052"),
  );
}

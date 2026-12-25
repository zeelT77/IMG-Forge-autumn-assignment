// Every error leaves the gateway in the same shape:
//   { "error": { "code": "not_found", "message": "no task \"CHK-9\"" } }

import { Code, ConnectError } from "@connectrpc/connect";
import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";

export class HttpError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// gRPC has its own error codes. This is what they are called on the web.
const fromGrpc: Partial<Record<Code, [status: number, code: string]>> = {
  [Code.InvalidArgument]: [400, "invalid"],
  [Code.Unauthenticated]: [401, "unauthenticated"],
  [Code.PermissionDenied]: [403, "forbidden"],
  [Code.NotFound]: [404, "not_found"],
  [Code.AlreadyExists]: [409, "already_exists"],
  [Code.FailedPrecondition]: [409, "not_possible"],
  [Code.Aborted]: [409, "changed_by_someone_else"],
};

function toHttpError(error: FastifyError | Error): HttpError {
  if (error instanceof HttpError) return error;
  if (error instanceof ConnectError) {
    const known = fromGrpc[error.code];
    // These messages are written for people, so they can be shown.
    if (known) return new HttpError(...known, error.rawMessage);
    if (error.code === Code.Unavailable || error.code === Code.DeadlineExceeded) {
      return new HttpError(503, "unavailable", "Part of Forge is not available right now. Try again soon.");
    }
  }
  // Fastify's own errors, e.g. a body that does not match the schema.
  if ("statusCode" in error && error.statusCode && error.statusCode < 500) {
    const code = error.statusCode === 429 ? "too_many_requests" : "invalid";
    return new HttpError(error.statusCode, code, error.message);
  }
  return new HttpError(500, "internal", "Something went wrong.");
}

export function errorHandler(error: FastifyError | Error, request: FastifyRequest, reply: FastifyReply): void {
  const { status, code, message } = toHttpError(error);
  // Log the real cause. The browser gets only the friendly version.
  if (status >= 500) request.log.error(error);
  reply.status(status).send({ error: { code, message } });
}

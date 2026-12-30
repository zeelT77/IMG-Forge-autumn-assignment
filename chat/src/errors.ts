import { Code, ConnectError } from "@connectrpc/connect";

import { isDown } from "./services.ts";

/** An error whose message may be shown to the person. */
export class ChatError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export const notFound = () => new ChatError("not_found", "This conversation does not exist, or you can't see it.");

export function forPeople(error: unknown): ChatError {
  if (error instanceof ChatError) return error;
  if (isDown(error)) {
    return new ChatError("unavailable", "Part of Forge is not available right now. Try again soon.");
  }
  if (error instanceof ConnectError && error.code === Code.NotFound) return notFound();
  if (error instanceof ConnectError && error.code === Code.Unauthenticated) {
    return new ChatError("unauthenticated", "Log in to continue.");
  }
  return new ChatError("internal", "Something went wrong.");
}

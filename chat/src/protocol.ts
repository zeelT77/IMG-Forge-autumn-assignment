// What the browser and Chat say to each other. Every message is one JSON text.
//
//   browser -> Chat   { "id": 7, "do": "send", ... }        a request
//   Chat -> browser   { "re": 7, "ok": { ... } }            its answer
//                     { "re": 7, "error": { "code", "message" } }
//   Chat -> browser   { "event": "message", ... }           news that nobody asked for

import { type Static, Type } from "typebox";
import { Compile } from "typebox/compile";

import type { Person } from "./people.ts";
import type { RoomKind } from "./store.ts";

export const MAX_TEXT = 4_000;

const Uuid = Type.String({ pattern: "^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$" });
const MessageId = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });

const requests = {
  /** All my rooms with their unread counts, and who is online. */
  rooms: Type.Object({}),
  /** Opens a room. For kind "direct", the key is the other person's ID. */
  open: Type.Object({
    kind: Type.Union([Type.Literal("project"), Type.Literal("task"), Type.Literal("direct")]),
    key: Type.String({ minLength: 1, maxLength: 60 }),
  }),
  /** Older messages. */
  history: Type.Object({ roomId: Uuid, before: MessageId }),
  send: Type.Object({
    roomId: Uuid,
    text: Type.String({ maxLength: MAX_TEXT }),
    clientId: Uuid,
    mentions: Type.Array(Uuid, { maxItems: 30 }),
  }),
  read: Type.Object({ roomId: Uuid, messageId: MessageId }),
  typing: Type.Object({ roomId: Uuid }),
};

export type Requests = { [Name in keyof typeof requests]: Static<(typeof requests)[Name]> };
export type RequestName = keyof Requests;

const checks = Object.fromEntries(
  Object.entries(requests).map(([name, schema]) => [name, Compile(schema)]),
) as Record<string, { Check(value: unknown): boolean }>;

export interface Request {
  id: number;
  do: RequestName;
  body: Requests[RequestName];
}

/** Returns undefined if this is not a request that we know. */
export function parseRequest(text: string): Request | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || !("id" in value) || !("do" in value)) return undefined;
  if (typeof value.id !== "number" || typeof value.do !== "string") return undefined;
  if (!Object.hasOwn(checks, value.do) || !checks[value.do]!.Check(value)) return undefined;
  return { id: value.id, do: value.do as RequestName, body: value as unknown as Requests[RequestName] };
}

export interface MessageView {
  id: number;
  roomId: string;
  author: string;
  text: string;
  at: string;
  /** So the browser recognizes its own message. */
  clientId: string;
}

export interface RoomView {
  id: string;
  kind: RoomKind;
  /** The other person's ID for a direct conversation. */
  key: string;
  title: string;
}

export type News =
  | { event: "hello"; memberId: string }
  | { event: "message"; room: RoomView; message: MessageView; author: Person; mentionsYou: boolean; follow: boolean }
  | { event: "typing"; roomId: string; memberId: string }
  | { event: "presence"; memberId: string; online: boolean }
  | { event: "read"; roomId: string; messageId: number }
  | { event: "person"; person: Person };

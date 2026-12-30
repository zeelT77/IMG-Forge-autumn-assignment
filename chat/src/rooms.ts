// What Chat does: one function for each request in protocol.ts.

import { randomUUID } from "node:crypto";

import type { Logger } from "pino";

import { type Access, directKey, membersOf, projectOf } from "./access.ts";
import type { Caller } from "./auth.ts";
import { ChatError, notFound } from "./errors.ts";
import { type Connection, type Online, tell } from "./online.ts";
import type { People } from "./people.ts";
import type { MessageView, RequestName, Requests, RoomView } from "./protocol.ts";
import { asCaller, isDown, type Services } from "./services.ts";
import type { Message, Room, Store } from "./store.ts";

interface Call {
  connection: Connection;
  caller: Caller;
  correlationId: string;
}
type Handlers = { [Name in RequestName]: (call: Call, body: Requests[Name]) => Promise<object> };

interface Parts {
  store: Store;
  access: Access;
  people: People;
  online: Online;
  tracker: Services["tracker"];
  log: Logger;
}

export class Rooms {
  #parts: Parts;

  constructor(parts: Parts) {
    this.#parts = parts;
  }

  handle = <Name extends RequestName>(name: Name, body: Requests[Name], connection: Connection, correlationId: string) =>
    this.#handlers[name]({ connection, caller: connection.caller, correlationId }, body);

  #handlers: Handlers = {
    rooms: async ({ caller, correlationId }) => {
      const { store, access, people, online, log } = this.#parts;
      // Without Tracker nobody can know the projects. Direct messages still work.
      const projects = await access.projects(caller, correlationId).catch((error) => {
        if (!isDown(error)) throw error;
        log.warn({ correlation_id: correlationId }, "showing only direct messages, because Tracker is down");
        return undefined;
      });
      for (const [key, project] of projects ?? []) await store.room("project", key, project.name);
      const rooms = await store.roomsOf(caller.memberId, [...(projects?.keys() ?? [])]);
      const others = rooms.filter((r) => r.kind === "direct").map((r) => otherIn(r, caller.memberId));
      return {
        rooms: rooms.map((r) => ({
          ...viewRoom(r, caller.memberId),
          unread: r.unread,
          mentioned: r.mentioned,
          lastAt: r.lastAt?.toISOString() ?? null,
        })),
        people: await people.get(others),
        online: online.members(),
        complete: projects !== undefined,
      };
    },

    open: async ({ caller, correlationId }, { kind, key }) => {
      const { store, people } = this.#parts;
      const room = await this.#find(caller, kind, key, correlationId);
      const lastRead = await store.lastRead(room.id, caller.memberId);
      const page = await this.#page(room.id);
      return {
        room: viewRoom(room, caller.memberId),
        lastRead,
        ...page,
        people: room.kind === "direct" ? merge(page.people, await people.get(membersOf(room.key))) : page.people,
      };
    },

    history: async (call, { roomId, before }) => {
      const room = await this.#allowed(call, roomId);
      return this.#page(room.id, before);
    },

    send: async (call, { roomId, text, clientId, mentions }) => {
      const { store, access, people } = this.#parts;
      const { caller, correlationId } = call;
      const trimmed = text.trim();
      if (!trimmed) throw new ChatError("invalid", "Write something first.");
      const room = await this.#allowed(call, roomId);
      if (room.kind === "direct") {
        const [other] = await people.get([otherIn(room, caller.memberId)]);
        if (other!.hasLeft) throw new ChatError("not_possible", `${other!.name} has left and can't read this.`);
      } else if ((await access.projects(caller, correlationId)).get(projectOf(room.key))?.archived) {
        throw new ChatError("not_possible", "This project is archived, so nobody can write here.");
      }
      const followers = room.kind === "task" ? await this.#responsible(call, room) : [];
      const { message, isNew } = await store.addMessage({
        roomId,
        authorId: caller.memberId,
        text: trimmed,
        clientId,
        mentions: [...new Set(mentions)].filter((id) => id !== caller.memberId),
        followers,
      });
      if (message.roomId !== roomId) throw new ChatError("invalid", "This message was already sent to another room.");
      // Not awaited: the author does not have to wait until everyone has it.
      if (isNew) void this.#deliver(room, message, mentions, correlationId);
      return { message: viewMessage(message) };
    },

    read: async (call, { roomId, messageId }) => {
      const { store, online } = this.#parts;
      const room = await this.#allowed(call, roomId);
      await store.markRead(room, call.caller.memberId, messageId);
      // The same person's other windows.
      online.tellMember(call.caller.memberId, { event: "read", roomId, messageId }, call.connection);
      return {};
    },

    typing: async (call, { roomId }) => {
      const room = await this.#allowed(call, roomId);
      const { memberId } = call.caller;
      for (const connection of await this.#audience(room, call.correlationId)) {
        if (connection.caller.memberId !== memberId) tell(connection, { event: "typing", roomId, memberId });
      }
      return {};
    },
  };

  async #find(caller: Caller, kind: Room["kind"], key: string, correlationId: string): Promise<Room> {
    const { store, access, people, tracker } = this.#parts;
    if (kind === "direct") {
      const other = key.toLowerCase();
      if (!/^[0-9a-f-]{36}$/.test(other) || other === caller.memberId) throw notFound();
      if (!(await people.exists(other))) throw notFound();
      return store.room("direct", directKey(caller.memberId, other));
    }
    const upper = key.toUpperCase();
    const project = (await access.projects(caller, correlationId)).get(projectOf(upper));
    if (!project) throw notFound();
    if (kind === "project") return store.room("project", projectOf(upper), project.name);
    // Tracker says whether this task exists, and what it is called.
    const { task } = await tracker.getTask({ task: upper }, asCaller(caller, correlationId));
    return store.room("task", task!.key, task!.title);
  }

  async #allowed({ caller, correlationId }: Call, roomId: string): Promise<Room> {
    const room = await this.#parts.store.roomById(roomId);
    // The same answer in both cases, so nobody can find out which rooms exist.
    if (!room || !(await this.#parts.access.maySee(caller, room, correlationId))) throw notFound();
    return room;
  }

  /** The people whose work this is. They should hear about a message on their task. */
  async #responsible({ caller, correlationId }: Call, room: Room): Promise<string[]> {
    try {
      const { task } = await this.#parts.tracker.getTask({ task: room.key }, asCaller(caller, correlationId));
      return [task?.assignee, task?.reviewer, task?.createdBy].flatMap((p) => (p && !p.hasLeft ? [p.memberId] : []));
    } catch (error) {
      if (isDown(error)) return []; // the message matters more
      throw error;
    }
  }

  async #page(roomId: string, before?: number) {
    const { store, people } = this.#parts;
    const { messages, more } = await store.messages(roomId, before);
    return {
      messages: messages.map(viewMessage),
      more,
      people: await people.get(messages.map((m) => m.authorId)),
    };
  }

  async #deliver(room: Room, message: Message, mentions: string[], correlationId: string): Promise<void> {
    const { store, people, log } = this.#parts;
    try {
      const [author] = await people.get([message.authorId]);
      const followers = room.kind === "task" ? await store.followersOf(room.id) : undefined;
      for (const connection of await this.#audience(room, correlationId)) {
        const { memberId } = connection.caller;
        tell(connection, {
          event: "message",
          room: viewRoom(room, memberId),
          message: viewMessage(message),
          author: author!,
          mentionsYou: mentions.includes(memberId),
          follow: followers?.has(memberId) ?? true,
        });
      }
    } catch (error) {
      // It is saved. Everybody sees it the next time they open the room.
      log.error({ error: String(error), correlation_id: correlationId }, "could not deliver a message");
    }
  }

  /** Everyone who is connected and may see this room at this moment. */
  async #audience(room: Room, correlationId: string): Promise<Connection[]> {
    const { access, online } = this.#parts;
    if (room.kind === "direct") return membersOf(room.key).flatMap(online.of);
    const all = await Promise.all(
      online.all().map(async (connection) => {
        const may = await access.maySee(connection.caller, room, correlationId).catch(() => false);
        return may ? connection : undefined;
      }),
    );
    return all.filter((connection) => connection !== undefined);
  }
}

const otherIn = (room: Room, memberId: string): string => membersOf(room.key).find((id) => id !== memberId)!;

const viewRoom = (room: Room, memberId: string): RoomView => ({
  id: room.id,
  kind: room.kind,
  key: room.kind === "direct" ? otherIn(room, memberId) : room.key,
  title: room.title,
});

const viewMessage = (m: Message): MessageView => ({
  id: m.id,
  roomId: m.roomId,
  author: m.authorId,
  text: m.text,
  at: m.at.toISOString(),
  clientId: m.clientId,
});

const merge = <T extends { id: string }>(a: T[], b: T[]): T[] => [
  ...new Map([...a, ...b].map((item) => [item.id, item])).values(),
];

export const newCorrelationId = (): string => randomUUID();

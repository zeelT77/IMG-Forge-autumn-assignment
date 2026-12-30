// Who is connected right now. This lives in memory, so there can be only one Chat
// process. With more than one, they would have to tell each other through RabbitMQ.

import type { WebSocket } from "ws";

import type { Caller } from "./auth.ts";
import type { News } from "./protocol.ts";

// Loading the page again breaks the connection for a moment. Nobody should notice.
const GRACE = 4_000;

export interface Connection {
  socket: WebSocket;
  caller: Caller;
}

export class Online {
  #members = new Map<string, Set<Connection>>();
  #leaving = new Map<string, NodeJS.Timeout>();
  #grace: number;

  constructor(grace = GRACE) {
    this.#grace = grace;
  }

  add(connection: Connection): void {
    const { memberId } = connection.caller;
    const connections = this.#members.get(memberId);
    if (connections) {
      connections.add(connection);
      clearTimeout(this.#leaving.get(memberId));
      this.#leaving.delete(memberId);
      return;
    }
    this.#members.set(memberId, new Set([connection]));
    this.tellEveryone({ event: "presence", memberId, online: true });
  }

  remove(connection: Connection): void {
    const { memberId } = connection.caller;
    const connections = this.#members.get(memberId);
    if (!connections?.delete(connection) || connections.size) return;
    const leave = () => {
      this.#leaving.delete(memberId);
      this.#members.delete(memberId);
      this.tellEveryone({ event: "presence", memberId, online: false });
    };
    this.#leaving.set(memberId, setTimeout(leave, this.#grace).unref());
  }

  members = (): string[] => [...this.#members.keys()];

  of = (memberId: string): Connection[] => [...(this.#members.get(memberId) ?? [])];

  all = (): Connection[] => [...this.#members.values()].flatMap((connections) => [...connections]);

  tellEveryone(news: News): void {
    for (const connection of this.all()) tell(connection, news);
  }

  tellMember(memberId: string, news: News, except?: Connection): void {
    for (const connection of this.of(memberId)) if (connection !== except) tell(connection, news);
  }
}

export function tell(connection: Connection, news: News): void {
  if (connection.socket.readyState === connection.socket.OPEN) connection.socket.send(JSON.stringify(news));
}

// The WebSocket server. A WebSocket is a phone call that stays open: both sides can
// speak at any time. So Chat can tell the browser about a new message at once.

import { createServer, type IncomingMessage, type Server } from "node:http";

import type { Logger } from "pino";
import { type WebSocket, WebSocketServer } from "ws";

import { Access } from "./access.ts";
import { TokenChecker, tokenFrom } from "./auth.ts";
import { ChatError, forPeople, notFound } from "./errors.ts";
import { type Connection, Online, tell } from "./online.ts";
import type { People } from "./people.ts";
import { MAX_TEXT, parseRequest, type Request, type Requests } from "./protocol.ts";
import { newCorrelationId, Rooms } from "./rooms.ts";
import type { Services } from "./services.ts";
import type { Store } from "./store.ts";

/** Under /api, because the login cookie is sent only there. */
export const PATH = "/api/chat";

// Why a connection was closed. The website reacts to these numbers.
const LOGGED_OUT = 4401;
const TRY_LATER = 1013;

const HEARTBEAT = 30_000;
const MOST_CONNECTIONS = 20; // for one person

export interface ChatServer {
  http: Server;
  close(): Promise<void>;
}

export function makeServer(parts: {
  store: Store;
  services: Services;
  people: People;
  log: Logger;
  /** Shorter in tests. */
  grace?: number;
}): ChatServer {
  const { store, services, people, log } = parts;
  const online = new Online(parts.grace);
  const checker = new TokenChecker(services.identity);
  const rooms = new Rooms({
    store,
    people,
    online,
    log,
    access: new Access(services.tracker),
    tracker: services.tracker,
  });

  people.onChange = (person) => {
    online.tellEveryone({ event: "person", person });
    // Their token may still be valid for a while, but they are not a member any more.
    if (person.hasLeft) for (const { socket } of online.of(person.id)) socket.close(LOGGED_OUT, "not a member");
  };

  const http = createServer((request, response) => {
    response.writeHead(request.url === "/health" ? 200 : 404).end();
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_TEXT * 4 + 4_000 });

  http.on("upgrade", (request, socket, head) => {
    socket.on("error", () => socket.destroy());
    if (request.url?.split("?", 1)[0] !== PATH || !fromOurSite(request)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(request, socket, head, (ws) => void welcome(ws, request));
  });

  async function welcome(socket: WebSocket, request: IncomingMessage): Promise<void> {
    socket.on("error", (error) => log.warn({ error: String(error) }, "a connection broke"));
    // What the browser says while we still check the token must not get lost.
    const early: string[] = [];
    let connection: Connection | undefined;
    const allowance = new Allowance();
    socket.on("message", (data, isBinary) => {
      if (isBinary || !allowance.take()) return socket.close(1008, "too many messages");
      if (connection) void answer(connection, data.toString());
      else early.push(data.toString());
    });

    const token = tokenFrom(request.headers.cookie);
    let caller;
    try {
      caller = token && (await checker.check(token));
    } catch (error) {
      log.warn({ error: String(error) }, "cannot check a token now");
      return socket.close(TRY_LATER, "try again soon");
    }
    if (!caller) return socket.close(LOGGED_OUT, "log in");
    const [person] = await people.get([caller.memberId]).catch(() => []);
    if (person?.hasLeft) return socket.close(LOGGED_OUT, "not a member");
    if (socket.readyState !== socket.OPEN) return;
    if (online.of(caller.memberId).length >= MOST_CONNECTIONS) return socket.close(1008, "too many connections");

    const mine: Connection = { socket, caller };
    connection = mine;
    const end = setTimeout(() => socket.close(LOGGED_OUT, "log in again"), caller.expiresAt - Date.now());
    let alive = true;
    socket.on("pong", () => (alive = true));
    const heartbeat = setInterval(() => {
      if (!alive) return socket.terminate(); // a laptop was closed, or the network is gone
      alive = false;
      socket.ping();
    }, HEARTBEAT);
    socket.on("close", () => {
      clearTimeout(end);
      clearInterval(heartbeat);
      online.remove(mine);
    });
    if (!caller.isAgent) online.add(mine); // an agent only comes to say something
    tell(mine, { event: "hello", memberId: caller.memberId });
    for (const text of early) void answer(mine, text);
  }

  async function answer(connection: Connection, text: string): Promise<void> {
    const request = parseRequest(text);
    const reply = (value: object) =>
      connection.socket.readyState === connection.socket.OPEN && connection.socket.send(JSON.stringify(value));
    if (!request) {
      const error = new ChatError("invalid", "Chat did not understand this request.");
      reply({ re: requestId(text), error: { code: error.code, message: error.message } });
      return;
    }
    const correlationId = newCorrelationId();
    const start = performance.now();
    const entry = { do: request.do, member_id: connection.caller.memberId, correlation_id: correlationId };
    try {
      if (connection.caller.isAgent && !agentMay(request)) throw notFound();
      const ok = await rooms.handle(request.do, request.body, connection, correlationId);
      reply({ re: request.id, ok });
      if (request.do !== "typing") log.info({ ...entry, ms: Math.round(performance.now() - start) }, "answered");
    } catch (error) {
      const shown = forPeople(error);
      if (shown.code === "internal") log.error({ ...entry, error: String(error) }, "failed");
      else log.info({ ...entry, code: shown.code }, "refused");
      reply({ re: request.id, error: { code: shown.code, message: shown.message } });
    }
  }

  return {
    http,
    async close() {
      for (const client of sockets.clients) client.close(1012, "restarting");
      setTimeout(() => sockets.clients.forEach((client) => client.terminate()), 1_000).unref();
      await new Promise((resolve) => http.close(resolve));
    },
  };
}

/** An agent can open the room of a project and write there, and nothing else. */
function agentMay({ do: what, body }: Request): boolean {
  return what === "send" || (what === "open" && (body as Requests["open"]).kind === "project");
}

/** Browsers let any website open a WebSocket to us. They always say which one it is. */
function fromOurSite(request: IncomingMessage): boolean {
  const { origin, host } = request.headers;
  if (!origin) return true; // not a browser
  const allowed = process.env.CHAT_ORIGINS?.split(",").map((o) => o.trim());
  if (allowed) return allowed.includes(origin);
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function requestId(text: string): number | null {
  try {
    const { id } = JSON.parse(text);
    return typeof id === "number" ? id : null;
  } catch {
    return null;
  }
}

/** Lets through 60 messages at once, and then 10 more each second. Nobody types that fast. */
class Allowance {
  #left = 60;
  #at = Date.now();

  take(): boolean {
    const now = Date.now();
    this.#left = Math.min(60, this.#left + ((now - this.#at) / 1000) * 10);
    this.#at = now;
    if (this.#left < 1) return false;
    this.#left -= 1;
    return true;
  }
}

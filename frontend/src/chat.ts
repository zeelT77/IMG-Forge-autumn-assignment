// The live connection to Chat. One for the whole page, and every screen reads the
// same state. When the connection breaks, it comes back by itself and asks for
// what was missed.

import { useEffect, useSyncExternalStore } from "react";

import type { Person } from "./api.ts";

export type RoomKind = "project" | "task" | "direct";

export interface Room {
  id: string;
  kind: RoomKind;
  /** CHK, CHK-1, or the other person's ID. */
  key: string;
  title: string;
  unread: number;
  /** One of the unread messages mentions you. */
  mentioned: boolean;
  lastAt: string | null;
}

export interface Message {
  /** Not known yet while it is being sent. */
  id: number | null;
  roomId: string;
  author: string;
  text: string;
  at: string;
  clientId: string;
  failed?: string;
}

/** A room that is open on the screen. */
export interface Conversation {
  room?: Pick<Room, "id" | "kind" | "key" | "title">;
  messages: Message[];
  more: boolean;
  /** Everything after this was new when you opened the room. */
  lastRead: number;
  error?: string;
}

export interface ChatState {
  connected: boolean;
  /** Undefined until the first answer. */
  rooms: Room[] | undefined;
  /** False if Tracker did not answer, so the projects are missing. */
  complete: boolean;
  people: Record<string, Person>;
  online: string[];
  /** Who is typing where, and until when we believe it. */
  typing: { roomId: string; memberId: string; until: number }[];
  open: Record<string, Conversation>;
}

const nothing: ChatState = {
  connected: false,
  rooms: undefined,
  complete: true,
  people: {},
  online: [],
  typing: [],
  open: {},
};

const LOGGED_OUT = 4401; // as in chat/src/server.ts
const PATIENCE = 10_000;
const TYPING_LASTS = 5_000;

export const roomName = (kind: RoomKind, key: string): string => `${kind}:${kind === "direct" ? key : key.toUpperCase()}`;

class Chat {
  #state = nothing;
  #listeners = new Set<() => void>();
  #socket: WebSocket | null = null;
  #running = false;
  #failures = 0;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #next = 1;
  #waiting = new Map<number, { resolve: (ok: any) => void; reject: (error: Error) => void }>();
  #viewers = new Map<string, number>();
  #lastTyping = 0;
  #me = "";
  #onLoggedOut = () => {};

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };
  state = () => this.#state;

  #set(changes: Partial<ChatState>): void {
    this.#state = { ...this.#state, ...changes };
    for (const listener of this.#listeners) listener();
  }

  #change(name: string, changes: (old: Conversation) => Partial<Conversation>): void {
    const old = this.#state.open[name];
    if (old) this.#set({ open: { ...this.#state.open, [name]: { ...old, ...changes(old) } } });
  }

  // ---- The connection ----

  start(me: string, onLoggedOut: () => void): void {
    this.#me = me;
    this.#onLoggedOut = onLoggedOut;
    this.#running = true;
    window.addEventListener("online", this.#connectNow);
    this.#connect();
  }

  /** Forgets everything too, because the next person may use the same browser. */
  stop(): void {
    this.#running = false;
    window.removeEventListener("online", this.#connectNow);
    clearTimeout(this.#retry);
    this.#socket?.close();
    this.#socket = null;
    this.#failures = 0;
    this.#giveUpWaiting();
    this.#set(nothing);
  }

  #connectNow = () => {
    clearTimeout(this.#retry);
    if (!this.#socket) this.#connect();
  };

  #connect(): void {
    const socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/api/chat`);
    this.#socket = socket;
    socket.onmessage = (event) => {
      if (socket === this.#socket) this.#receive(JSON.parse(String(event.data)));
    };
    socket.onclose = (event) => {
      if (socket !== this.#socket) return;
      this.#socket = null;
      this.#giveUpWaiting();
      this.#set({ connected: false, online: [], typing: [] });
      if (event.code === LOGGED_OUT) this.#onLoggedOut();
      // Wait longer after each failure, and not all browsers at the same moment.
      const wait = Math.min(15_000, 1_000 * 2 ** this.#failures) * (0.7 + Math.random() * 0.6);
      this.#failures += 1;
      if (this.#running) this.#retry = setTimeout(() => this.#connect(), wait);
    };
  }

  #giveUpWaiting(): void {
    for (const { reject } of this.#waiting.values()) reject(new Offline());
    this.#waiting.clear();
  }

  #ask(what: string, body: object = {}): Promise<any> {
    const socket = this.#socket;
    if (!socket || !this.#state.connected) return Promise.reject(new Offline());
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiting.delete(id);
        reject(new Offline());
      }, PATIENCE);
      const end = () => clearTimeout(timer);
      this.#waiting.set(id, {
        resolve: (ok) => (end(), resolve(ok)),
        reject: (error) => (end(), reject(error)),
      });
      socket.send(JSON.stringify({ id, do: what, ...body }));
    });
  }

  #receive(news: any): void {
    if ("re" in news) {
      const waiting = this.#waiting.get(news.re);
      this.#waiting.delete(news.re);
      if (news.error) waiting?.reject(new Error(news.error.message));
      else waiting?.resolve(news.ok);
    } else if (news.event === "hello") void this.#welcome();
    else if (news.event === "message") this.#onMessage(news);
    else if (news.event === "person") this.#know([news.person]);
    else if (news.event === "read") this.#markLocally(news.roomId);
    else if (news.event === "presence") {
      const others = this.#state.online.filter((id) => id !== news.memberId);
      this.#set({ online: news.online ? [...others, news.memberId] : others });
    } else if (news.event === "typing") {
      const typing = { roomId: news.roomId, memberId: news.memberId, until: Date.now() + TYPING_LASTS };
      this.#set({ typing: [...this.#stillTyping().filter((t) => !isSame(t, typing)), typing] });
      setTimeout(() => this.#set({ typing: this.#stillTyping() }), TYPING_LASTS + 50);
    }
  }

  #stillTyping = () => this.#state.typing.filter((t) => t.until > Date.now());

  /** After every new connection: load the list, and what was missed in open rooms. */
  async #welcome(): Promise<void> {
    this.#failures = 0;
    this.#set({ connected: true });
    for (const name of this.#viewers.keys()) void this.#load(name);
    await this.refresh();
  }

  async refresh(): Promise<void> {
    try {
      const { rooms, people, online, complete } = await this.#ask("rooms");
      this.#know(people);
      this.#set({ rooms, online, complete });
    } catch {
      // The next connection asks again.
    }
  }

  #know(people: Person[]): void {
    this.#set({ people: { ...this.#state.people, ...Object.fromEntries(people.map((p) => [p.id, p])) } });
  }

  // ---- Rooms ----

  /** While a screen shows a room, it stays up to date. Call the result when it leaves. */
  view(name: string): () => void {
    this.#viewers.set(name, (this.#viewers.get(name) ?? 0) + 1);
    if (!this.#state.open[name]) {
      this.#set({ open: { ...this.#state.open, [name]: { messages: [], more: false, lastRead: 0 } } });
    }
    if (this.#state.connected) void this.#load(name);
    return () => {
      const left = this.#viewers.get(name)! - 1;
      if (left) this.#viewers.set(name, left);
      else this.#viewers.delete(name);
    };
  }

  async #load(name: string): Promise<void> {
    const at = name.indexOf(":");
    try {
      const page = await this.#ask("open", { kind: name.slice(0, at), key: name.slice(at + 1) });
      this.#know(page.people);
      this.#change(name, (old) => {
        // Messages that are on their way, or that arrived while we were asking.
        const known = new Set(page.messages.map((m: Message) => m.clientId));
        const newest = page.messages.at(-1)?.id ?? 0;
        const extra = old.messages.filter((m) => !known.has(m.clientId) && (m.id === null || m.id > newest));
        // Older pages stay only if nothing is missing between them and this page.
        const first = page.messages[0]?.id ?? 0;
        const touches = old.messages.some((m) => known.has(m.clientId));
        const older = touches ? old.messages.filter((m) => m.id !== null && m.id < first) : [];
        return {
          room: page.room,
          error: undefined,
          lastRead: old.room ? old.lastRead : page.lastRead,
          more: older.length ? old.more : page.more,
          messages: [...older, ...page.messages, ...extra],
        };
      });
    } catch (error) {
      if (!(error instanceof Offline)) this.#change(name, () => ({ error: (error as Error).message }));
    }
  }

  async older(name: string): Promise<void> {
    const conversation = this.#state.open[name];
    const before = conversation?.messages.find((m) => m.id !== null)?.id;
    if (!conversation?.room || !before) return;
    const page = await this.#ask("history", { roomId: conversation.room.id, before });
    this.#know(page.people);
    this.#change(name, (old) => {
      const known = new Set(old.messages.map((m) => m.clientId));
      return { more: page.more, messages: [...page.messages.filter((m: Message) => !known.has(m.clientId)), ...old.messages] };
    });
  }

  /** The message is on the screen at once. If sending fails, it says so and stays. */
  send(name: string, text: string, mentions: string[]): void {
    const room = this.#state.open[name]?.room;
    if (!room) return;
    this.#lastTyping = 0;
    const message: Message = {
      id: null,
      roomId: room.id,
      author: this.#me,
      text,
      at: new Date().toISOString(),
      clientId: crypto.randomUUID(),
    };
    this.#change(name, (old) => ({ messages: [...old.messages, message] }));
    void this.#deliver(name, message, mentions);
  }

  retry(name: string, message: Message, mentions: string[]): void {
    this.#replace(name, message.clientId, { ...message, failed: undefined });
    void this.#deliver(name, message, mentions);
  }

  async #deliver(name: string, message: Message, mentions: string[]): Promise<void> {
    const { roomId, text, clientId } = message;
    try {
      const { message: saved } = await this.#ask("send", { roomId, text, clientId, mentions });
      this.#replace(name, clientId, saved);
      this.#touch(roomId, saved.at);
    } catch (error) {
      // Sending it again is safe: Chat recognizes the clientId.
      this.#replace(name, clientId, { ...message, failed: (error as Error).message });
    }
  }

  #replace(name: string, clientId: string, by: Message): void {
    this.#change(name, (old) => ({ messages: old.messages.map((m) => (m.clientId === clientId ? by : m)) }));
  }

  #onMessage(news: any): void {
    const { room, message, author, mentionsYou, follow } = news;
    const mine = message.author === this.#me;
    this.#know([author]);
    this.#set({ typing: this.#state.typing.filter((t) => !isSame(t, { roomId: room.id, memberId: message.author })) });

    const name = roomName(room.kind, room.key);
    this.#change(name, (old) => {
      if (old.messages.some((m) => m.clientId === message.clientId)) {
        return { messages: old.messages.map((m) => (m.clientId === message.clientId ? message : m)) };
      }
      const sending = old.messages.filter((m) => m.id === null);
      const saved = old.messages.filter((m) => m.id !== null);
      return { messages: [...[...saved, message].sort((a, b) => a.id! - b.id!), ...sending] };
    });

    const rooms = this.#state.rooms;
    if (!rooms || !(follow || rooms.some((r) => r.id === room.id))) return;
    const old = rooms.find((r) => r.id === room.id) ?? { ...room, unread: 0, mentioned: false };
    const now: Room = {
      ...old,
      title: room.title || old.title,
      lastAt: message.at,
      unread: mine ? 0 : old.unread + 1,
      mentioned: !mine && (old.mentioned || mentionsYou),
    };
    this.#set({ rooms: [now, ...rooms.filter((r) => r.id !== room.id)] });
  }

  #touch(roomId: string, at: string): void {
    const rooms = this.#state.rooms;
    if (!rooms) return;
    if (!rooms.some((r) => r.id === roomId)) return void this.refresh(); // my first message there
    this.#set({ rooms: rooms.map((r) => (r.id === roomId ? { ...r, lastAt: at } : r)) });
  }

  /** You have seen everything in this room. */
  read(name: string): void {
    const conversation = this.#state.open[name];
    const newest = conversation?.messages.findLast((m) => m.id !== null)?.id;
    if (!conversation?.room || !newest) return;
    const room = this.#state.rooms?.find((r) => r.id === conversation.room!.id);
    if (!room?.unread) return;
    this.#markLocally(room.id);
    this.#ask("read", { roomId: room.id, messageId: newest }).catch(() => {});
  }

  #markLocally(roomId: string): void {
    this.#set({ rooms: this.#state.rooms?.map((r) => (r.id === roomId ? { ...r, unread: 0, mentioned: false } : r)) });
  }

  /** Tells the others that you are typing, but not with every key. */
  typing(name: string): void {
    const room = this.#state.open[name]?.room;
    if (!room || Date.now() - this.#lastTyping < 3_000) return;
    this.#lastTyping = Date.now();
    this.#ask("typing", { roomId: room.id }).catch(() => {});
  }
}

class Offline extends Error {
  constructor() {
    super("Not sent. Chat isn't connected right now.");
  }
}

const isSame = (a: { roomId: string; memberId: string }, b: { roomId: string; memberId: string }) =>
  a.roomId === b.roomId && a.memberId === b.memberId;

export const chat = new Chat();

export const useChat = (): ChatState => useSyncExternalStore(chat.subscribe, chat.state);

/** Messages that wait for you, in all rooms. */
export const useUnreadChats = (): number =>
  useChat().rooms?.reduce((sum, room) => sum + room.unread, 0) ?? 0;

export function useConversation(kind: RoomKind, key: string): Conversation | undefined {
  const name = roomName(kind, key);
  useEffect(() => chat.view(name), [name]);
  return useChat().open[name];
}

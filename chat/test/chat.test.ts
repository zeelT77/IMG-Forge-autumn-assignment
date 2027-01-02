// Runs the real Chat with a real database and real WebSockets, against a pretend
// Identity and Tracker. Needs only the database from deploy/.

import assert from "node:assert/strict";
import { generateKeyPairSync, type KeyObject, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, afterEach, beforeEach, test } from "node:test";

import { create } from "@bufbuild/protobuf";
import { Code, ConnectError, createRouterTransport } from "@connectrpc/connect";
import { SignJWT } from "jose";
import { Client } from "pg";
import pino from "pino";
import { WebSocket } from "ws";

import { IdentityService } from "../gen/forge/identity/v1/identity_service_pb.js";
import { MemberSchema, MemberStatus } from "../gen/forge/identity/v1/member_pb.js";
import { ProjectStatus } from "../gen/forge/tracker/v1/project_pb.js";
import { TrackerService } from "../gen/forge/tracker/v1/tracker_service_pb.js";
import { databaseConfig } from "../src/config.ts";
import { People } from "../src/people.ts";
import { type ChatServer, makeServer } from "../src/server.ts";
import { makeServices } from "../src/services.ts";
import { Store } from "../src/store.ts";

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const [asha, ravi, meera, dev] = [id(1), id(2), id(3), id(4)] as const;
const names: Record<string, string> = { [asha]: "Asha", [ravi]: "Ravi", [meera]: "Meera", [dev]: "Dev" };
const { publicKey, privateKey } = generateKeyPairSync("ed25519");

let projects: Record<string, string[]>; // who is in which project
let archived: boolean;
let down: { identity: boolean; tracker: boolean };
let store: Store;
let people: People;
let server: ChatServer;
let address: string;
let schema: string;
let open: Browser[];

const admin = new Client(databaseConfig());
await admin.connect();
after(() => admin.end());

const services = makeServices(
  createRouterTransport(({ service }) =>
    service(IdentityService, {
      getSigningKeys: () => ({
        keys: [{ keyId: "k", algorithm: "EdDSA", publicKeyPem: publicKey.export({ type: "spki", format: "pem" }) as string }],
      }),
      batchGetMembers({ memberIds }) {
        if (down.identity) throw new ConnectError("no", Code.Unavailable);
        return { members: memberIds.filter((m) => names[m]).map((m) => member(m)) };
      },
    }),
  ),
  createRouterTransport(({ service }) =>
    service(TrackerService, {
      listProjects(_request, { requestHeader }) {
        if (down.tracker) throw new ConnectError("no", Code.Unavailable);
        const who = whoAsks(requestHeader);
        const mine = Object.keys(projects).filter((key) => projects[key]!.includes(who));
        const status = archived ? ProjectStatus.ARCHIVED : ProjectStatus.ACTIVE;
        return { projects: mine.map((key) => ({ key, name: `Project ${key}`, status })) };
      },
      getTask({ task }, { requestHeader }) {
        if (down.tracker) throw new ConnectError("no", Code.Unavailable);
        if (task !== "CHK-1" || !projects.CHK!.includes(whoAsks(requestHeader))) {
          throw new ConnectError(`no task "${task}"`, Code.NotFound);
        }
        return { task: { key: "CHK-1", title: "Dark mode", assignee: { memberId: meera }, createdBy: { memberId: ravi } } };
      },
    }),
  ),
);

const member = (memberId: string, changes: object = {}) =>
  create(MemberSchema, { memberId, displayName: names[memberId]!, status: MemberStatus.ACTIVE, version: 1n, ...changes });

const whoAsks = (headers: Headers): string =>
  JSON.parse(Buffer.from(headers.get("authorization")!.split(".")[1]!, "base64url").toString()).sub;

function sign(claims: Record<string, unknown> = {}, key: KeyObject = privateKey): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return new SignJWT({ iss: "forge-identity", kind: "human", exp, ...claims })
    .setProtectedHeader({ alg: "EdDSA", kid: "k" })
    .sign(key);
}

/** A browser with an open connection. */
class Browser {
  socket: WebSocket;
  news: any[] = [];
  closed: Promise<number>;
  #next = 1;
  #answers = new Map<number, (answer: any) => void>();

  constructor(token: string, headers: Record<string, string> = {}) {
    this.socket = new WebSocket(address, { headers: { cookie: `other=1; forge_token=${token}`, ...headers } });
    this.closed = new Promise((resolve) => this.socket.on("close", resolve));
    this.socket.on("error", () => {});
    this.socket.on("message", (data) => {
      const value = JSON.parse(data.toString());
      if ("re" in value) this.#answers.get(value.re)?.(value);
      else this.news.push(value);
    });
    open.push(this);
  }

  static async as(memberId: string): Promise<Browser> {
    const browser = new Browser(await sign({ sub: memberId }));
    await browser.wait("hello");
    return browser;
  }

  raw(request: object): Promise<any> {
    const number = this.#next++;
    const answer = new Promise((resolve) => this.#answers.set(number, resolve));
    this.socket.send(JSON.stringify({ id: number, ...request }));
    return answer;
  }

  async ask(what: string, body: object = {}): Promise<any> {
    const answer = await this.raw({ do: what, ...body });
    if (answer.error) throw new Error(answer.error.code);
    return answer.ok;
  }

  say = (roomId: string, text: string, mentions: string[] = [], clientId: string = randomUUID()) =>
    this.ask("send", { roomId, text, mentions, clientId });

  async wait(event: string, matches: (news: any) => boolean = () => true): Promise<any> {
    for (let i = 0; i < 200; i++) {
      const found = this.news.findIndex((n) => n.event === event && matches(n));
      if (found >= 0) return this.news.splice(found, 1)[0];
      await pause(10);
    }
    throw new Error(`no "${event}" came. Instead: ${JSON.stringify(this.news)}`);
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const refused = (code: string) => (error: Error) => error.message === code;

beforeEach(async () => {
  projects = { CHK: [asha, ravi, meera], NB: [asha, dev] };
  archived = false;
  down = { identity: false, tracker: false };
  open = [];
  schema = `test_${randomUUID().replaceAll("-", "")}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  store = await Store.open({ ...databaseConfig(), options: `-c search_path=${schema}` });
  const log = pino({ level: "silent" });
  people = new People(services.identity, log);
  server = makeServer({ store, services, people, log, grace: 100 });
  await new Promise<void>((resolve) => server.http.listen(0, "127.0.0.1", resolve));
  address = `ws://127.0.0.1:${(server.http.address() as AddressInfo).port}/api/chat`;
});

afterEach(async () => {
  for (const browser of open) browser.socket.terminate();
  await server.close();
  await store.close();
  await admin.query(`DROP SCHEMA ${schema} CASCADE`);
});

test("only a person with a valid login can connect", async () => {
  const stranger = generateKeyPairSync("ed25519").privateKey;
  const past = Math.floor(Date.now() / 1000) - 60;
  const wrong = [
    "",
    "abc",
    await sign({ sub: ravi }, stranger),
    await sign({ sub: ravi, exp: past }),
    await sign({ sub: ravi, iss: "someone" }),
    await sign({ sub: ravi, kind: "bot" }),
    await sign({ sub: ravi, scopes: ["tasks:read"] }), // from an access token for programs
  ];
  for (const token of wrong) assert.equal(await new Browser(token).closed, 4401);
});

test("another website cannot use my login", async () => {
  const token = await sign({ sub: ravi });
  assert.equal(await new Browser(token, { origin: "https://evil.example" }).closed, 1006); // never opened
  const { host } = new URL(address);
  await new Browser(token, { origin: `http://${host}` }).wait("hello");
});

test("the connection ends together with the login", async () => {
  const browser = new Browser(await sign({ sub: ravi, exp: Math.floor(Date.now() / 1000) + 1 }));
  await browser.wait("hello");
  assert.equal(await browser.closed, 4401);
});

test("a message reaches everyone in the project at once, and nobody else", async () => {
  const [r, m, d] = [await Browser.as(ravi), await Browser.as(meera), await Browser.as(dev)];
  const { room } = await r.ask("open", { kind: "project", key: "chk" });
  assert.deepEqual([room.kind, room.key, room.title], ["project", "CHK", "Project CHK"]);
  const { message } = await r.say(room.id, "  Hello @Meera, see CHK-1  ", [meera]);
  assert.equal(message.text, "Hello @Meera, see CHK-1");

  const news = await m.wait("message");
  assert.deepEqual([news.message.id, news.author.name, news.mentionsYou], [message.id, "Ravi", true]);
  assert.equal((await r.wait("message")).mentionsYou, false); // also in the author's other windows
  await pause(50);
  assert.equal(d.news.filter((n) => n.event === "message").length, 0);
});

test("rooms of other projects look like they do not exist", async () => {
  const [r, d] = [await Browser.as(ravi), await Browser.as(dev)];
  const { room } = await r.ask("open", { kind: "project", key: "CHK" });
  const thread = (await r.ask("open", { kind: "task", key: "CHK-1" })).room;
  for (const [kind, key] of [["project", "CHK"], ["task", "CHK-1"], ["project", "XYZ"], ["task", "NB-9"]]) {
    await assert.rejects(d.ask("open", { kind, key }), refused("not_found"));
  }
  for (const roomId of [room.id, thread.id, randomUUID()]) {
    await assert.rejects(d.say(roomId, "hi"), refused("not_found"));
    await assert.rejects(d.ask("history", { roomId, before: 99 }), refused("not_found"));
    await assert.rejects(d.ask("typing", { roomId }), refused("not_found"));
  }
});

test("unread messages are counted, and reading them clears the count", async () => {
  const [r, m] = [await Browser.as(ravi), await Browser.as(meera)];
  const { room } = await r.ask("open", { kind: "project", key: "CHK" });
  await r.say(room.id, "one");
  const { message } = await r.say(room.id, "two", [meera]);
  const mine = async (browser: Browser) => (await browser.ask("rooms")).rooms.find((x: any) => x.id === room.id);
  assert.deepEqual([(await mine(m)).unread, (await mine(m)).mentioned], [2, true]);
  assert.equal((await mine(r)).unread, 0); // my own messages are never unread

  const second = await Browser.as(meera); // a second window
  await m.ask("read", { roomId: room.id, messageId: message.id });
  assert.equal((await second.wait("read")).messageId, message.id);
  await m.ask("read", { roomId: room.id, messageId: 0 }); // never back
  assert.deepEqual([(await mine(m)).unread, (await mine(m)).mentioned], [0, false]);
});

test("a task has its own thread, and the people of the task follow it", async () => {
  const [a, r, m] = [await Browser.as(asha), await Browser.as(ravi), await Browser.as(meera)];
  const { room } = await r.ask("open", { kind: "task", key: "chk-1" });
  assert.equal(room.title, "Dark mode");
  await r.say(room.id, "Where should the switch be?");
  assert.equal((await m.wait("message")).follow, true); // assigned to her
  assert.equal((await a.wait("message")).follow, false); // may read it, but it is not her task

  const threads = async (b: Browser) => (await b.ask("rooms")).rooms.filter((x: any) => x.kind === "task");
  assert.deepEqual((await threads(m)).map((x: any) => [x.key, x.unread]), [["CHK-1", 1]]);
  assert.deepEqual(await threads(a), []);
  await a.ask("read", { roomId: room.id, messageId: 1 }); // only looking
  assert.deepEqual(await threads(a), []);
  await m.say(room.id, "In Settings, @Asha?", [asha]);
  assert.deepEqual((await threads(a)).map((x: any) => x.mentioned), [true]);
});

test("a direct conversation belongs to two people", async () => {
  const [a, r, d] = [await Browser.as(asha), await Browser.as(ravi), await Browser.as(dev)];
  const { room, people } = await r.ask("open", { kind: "direct", key: dev });
  assert.equal(room.key, dev);
  assert.deepEqual(people.map((p: any) => p.name).sort(), ["Dev", "Ravi"]);
  const direct = async (b: Browser) => (await b.ask("rooms")).rooms.filter((x: any) => x.kind === "direct");
  assert.deepEqual(await direct(d), []); // nothing written yet

  await r.say(room.id, "Hi Dev");
  assert.equal((await d.wait("message")).room.key, ravi); // for him, the room is called Ravi
  assert.equal((await d.ask("open", { kind: "direct", key: ravi })).room.id, room.id);
  // Not even an admin can read it.
  await assert.rejects(a.ask("history", { roomId: room.id, before: 99 }), refused("not_found"));
  for (const key of [ravi, id(9), "nobody"]) {
    await assert.rejects(r.ask("open", { kind: "direct", key }), refused("not_found"));
  }
});

test("our AI agent can write into a project, and nothing else", async () => {
  const [r, bot] = [await Browser.as(ravi), new Browser(await sign({ sub: asha, kind: "bot", scopes: ["agent"] }))];
  await bot.wait("hello");
  const { room } = await bot.ask("open", { kind: "project", key: "CHK" });
  await bot.say(room.id, "Standup");
  assert.equal((await r.wait("message")).message.text, "Standup");
  await assert.rejects(bot.ask("open", { kind: "direct", key: ravi }), /not_found/);
  await assert.rejects(bot.ask("rooms"), /not_found/);
  assert.ok(!(await r.ask("rooms")).online.includes(asha)); // it is not a person who is there
});

test("typing and being online are visible", async () => {
  const r = await Browser.as(ravi);
  const m = await Browser.as(meera);
  await r.wait("presence", (n) => n.memberId === meera && n.online);
  assert.deepEqual((await r.ask("rooms")).online.sort(), [ravi, meera]);
  const { room } = await m.ask("open", { kind: "project", key: "CHK" });
  await m.ask("typing", { roomId: room.id });
  assert.equal((await r.wait("typing")).memberId, meera);

  // Loading the page again: nobody notices.
  m.socket.close();
  await m.closed;
  const again = await Browser.as(meera);
  await pause(200);
  assert.equal(r.news.filter((n) => n.event === "presence" && n.memberId === meera).length, 0);
  again.socket.close();
  assert.equal((await r.wait("presence", (n) => n.memberId === meera)).online, false);
});

test("a message that is sent twice is saved once", async () => {
  const [r, m] = [await Browser.as(ravi), await Browser.as(meera)];
  const { room } = await r.ask("open", { kind: "project", key: "CHK" });
  const clientId = randomUUID();
  const [first, second] = await Promise.all([r.say(room.id, "Hi", [], clientId), r.say(room.id, "Hi", [], clientId)]);
  assert.equal(first.message.id, second.message.id);
  await m.wait("message");
  await pause(50);
  assert.equal(m.news.filter((n) => n.event === "message").length, 0);
});

test("older messages come page by page", async () => {
  const r = await Browser.as(ravi);
  const { room } = await r.ask("open", { kind: "project", key: "CHK" });
  for (let i = 1; i <= 55; i++) {
    await store.addMessage({ roomId: room.id, authorId: meera, text: `${i}`, clientId: randomUUID(), mentions: [], followers: [] });
  }
  const last = await r.ask("open", { kind: "project", key: "CHK" });
  assert.deepEqual([last.messages.length, last.messages[0].text, last.messages.at(-1).text, last.more], [50, "6", "55", true]);
  const first = await r.ask("history", { roomId: room.id, before: last.messages[0].id });
  assert.deepEqual([first.messages.map((m: any) => m.text), first.more], [["1", "2", "3", "4", "5"], false]);
});

test("without Identity, people keep chatting, and names come later", async () => {
  const r = await Browser.as(ravi);
  const { room } = await r.ask("open", { kind: "project", key: "CHK" });
  down.identity = true;
  const m = await Browser.as(meera); // the key for checking tokens is already known
  await m.say(room.id, "Still here");
  assert.equal((await r.wait("message")).author.name, "");
  people.save(member(meera)); // the event, or the next try
  assert.equal((await r.wait("person", (n) => n.person.id === meera)).person.name, "Meera");
  assert.equal((await r.ask("open", { kind: "project", key: "CHK" })).people[0].name, "Meera");
});

test("without Tracker, known projects and direct messages still work", async () => {
  const r = await Browser.as(ravi);
  const { room } = await r.ask("open", { kind: "project", key: "CHK" });
  down.tracker = true;
  await r.say(room.id, "Still here");
  // Chat has never asked about Meera's projects.
  const m = await Browser.as(meera);
  const { rooms, complete } = await m.ask("rooms");
  assert.deepEqual([rooms, complete], [[], false]);
  await assert.rejects(m.ask("open", { kind: "project", key: "CHK" }), refused("unavailable"));
  const direct = await m.ask("open", { kind: "direct", key: ravi });
  await m.say(direct.room.id, "Tracker is down");
  await r.wait("message", (n) => n.room.kind === "direct");
});

test("nobody writes in an archived project, or to someone who has left", async () => {
  const r = await Browser.as(ravi);
  const { room } = await r.ask("open", { kind: "direct", key: meera });
  const m = await Browser.as(meera);
  people.save(member(meera, { status: MemberStatus.GRADUATED, version: 2n }));
  assert.equal(await m.closed, 4401); // thrown out, although her token is still valid
  assert.equal(await new Browser(await sign({ sub: meera })).closed, 4401);
  await assert.rejects(r.say(room.id, "hi"), refused("not_possible"));

  archived = true;
  const a = await Browser.as(asha);
  const project = await a.ask("open", { kind: "project", key: "CHK" });
  await assert.rejects(a.say(project.room.id, "hi"), refused("not_possible"));
});

test("old news about a person does not replace newer news", () => {
  people.save(member(meera, { displayName: "Meera K", version: 5n }));
  people.save(member(meera, { displayName: "Meera", version: 4n }));
  return people.get([meera]).then(([person]) => assert.equal(person!.name, "Meera K"));
});

test("requests that make no sense are refused, and too many end the connection", async () => {
  const r = await Browser.as(ravi);
  const { room } = await r.ask("open", { kind: "project", key: "CHK" });
  const send = { do: "send", roomId: room.id, clientId: randomUUID(), mentions: [] };
  for (const wrong of [{ do: "delete" }, { do: "constructor" }, { do: "open", kind: "x", key: "CHK" }, { ...send, text: "x".repeat(4001) }, { ...send, text: 5 }]) {
    assert.equal((await r.raw(wrong)).error.code, "invalid");
  }
  assert.equal((await r.raw({ ...send, text: "   " })).error.code, "invalid");
  for (let i = 0; i < 80; i++) r.socket.send("{}");
  assert.equal(await r.closed, 1008);
});

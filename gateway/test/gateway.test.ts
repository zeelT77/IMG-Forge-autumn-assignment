// Runs the real gateway against a pretend Identity and Tracker, in memory.
// Needs neither Docker nor the other services.

import assert from "node:assert/strict";
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { beforeEach, test } from "node:test";

import { Code, ConnectError, createRouterTransport } from "@connectrpc/connect";
import { SignJWT } from "jose";

import { IdentityService } from "../gen/forge/identity/v1/identity_service_pb.js";
import { ProjectRole } from "../gen/forge/tracker/v1/project_pb.js";
import { TaskPriority, TaskState, TaskType } from "../gen/forge/tracker/v1/task_pb.js";
import { TrackerService } from "../gen/forge/tracker/v1/tracker_service_pb.js";
import { buildApp } from "../src/app.ts";
import { makeServices } from "../src/services.ts";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const HOUR = 3600;

function sign(claims: Record<string, unknown> = {}, key: KeyObject = privateKey): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ iss: "forge-identity", sub: "ravi-id", roles: [], exp: now + HOUR, ...claims })
    .setProtectedHeader({ alg: "EdDSA", kid: "key-1" })
    .sign(key);
}

let identityDown: boolean;
let keyRequests: number;
let calls: { name: string; request: any; headers: Headers }[];
let app: Awaited<ReturnType<typeof buildApp>>;
let cookie: string;

const task = {
  key: "CHK-1",
  title: "Dark mode",
  state: TaskState.IN_REVIEW,
  priority: TaskPriority.HIGH,
  type: TaskType.BUG,
  createdBy: { memberId: "ravi-id", name: "Ravi" },
  version: 3,
};

beforeEach(async () => {
  identityDown = false;
  keyRequests = 0;
  calls = [];
  const note = (name: string, request: unknown, headers: Headers) => calls.push({ name, request, headers });
  const member = { memberId: "ravi-id", displayName: "Ravi", platformRoles: ["admin"] };

  const identity = createRouterTransport(({ service }) =>
    service(IdentityService, {
      getSigningKeys() {
        keyRequests++;
        if (identityDown) throw new ConnectError("down", Code.Unavailable);
        const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
        return { keys: [{ keyId: "key-1", algorithm: "EdDSA", publicKeyPem }] };
      },
      async loginEmail({ password }) {
        if (password !== "right") throw new ConnectError("wrong email or password", Code.Unauthenticated);
        const seconds = BigInt(Math.floor(Date.now() / 1000) + HOUR);
        return { session: { accessToken: await sign(), accessTokenExpiresAt: { seconds }, member } };
      },
      getMember() {
        if (identityDown) throw new ConnectError("down", Code.Unavailable);
        return { member };
      },
    }),
  );
  const tracker = createRouterTransport(({ service }) =>
    service(TrackerService, {
      listTasks(request, { requestHeader }) {
        note("listTasks", request, requestHeader);
        return { tasks: [task], nextPageToken: "7" };
      },
      getTask(request) {
        if (request.task === "boom") throw new Error("secret database details");
        if (request.task !== "CHK-1") throw new ConnectError("no task", Code.NotFound);
        return {
          task: { ...task, assignee: { memberId: "meera-id", name: "Meera" } },
          comments: [{ body: "Hi", author: { memberId: "ravi-id", name: "Ravi" }, visibility: 2 }],
          timeline: [{ type: "handoff", data: { note: "Go" }, toPerson: { memberId: "meera-id", name: "Meera" } }],
        };
      },
      updateTask(request, { requestHeader }) {
        note("updateTask", request, requestHeader);
        if (request.expectedVersion !== 3) throw new ConnectError("someone changed the task", Code.Aborted);
        return { task: { ...task, version: 4 } };
      },
      addProjectMember(request, { requestHeader }) {
        note("addProjectMember", request, requestHeader);
        return { member: { memberId: request.memberId, name: "Meera" } };
      },
    }),
  );
  app = await buildApp(makeServices(identity, tracker));
  cookie = `forge_token=${await sign()}`;
});

const get = (url: string, headers: Record<string, string> = { cookie }) => app.inject({ url, headers });
const send = (method: "POST" | "PATCH", url: string, payload: object) =>
  app.inject({ method, url, payload, headers: { cookie } });

test("login sets a cookie that scripts and other websites cannot use", async () => {
  const response = await send("POST", "/api/login", { email: "ravi@example.com", password: "right" });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { member: { id: "ravi-id", name: "Ravi", avatarUrl: null, isAdmin: true } });
  const set = response.cookies[0]!;
  assert.equal(set.httpOnly, true);
  assert.equal(set.sameSite, "Strict");
  assert.ok(!response.body.includes(set.value), "the token must not be in the body");
  assert.equal((await get("/api/me", { cookie: `forge_token=${set.value}` })).statusCode, 200);
});

test("a wrong password is refused, and guessing is slowed down", async () => {
  const wrong = () => send("POST", "/api/login", { email: "ravi@example.com", password: "wrong" });
  const first = await wrong();
  assert.equal(first.statusCode, 401);
  assert.equal(first.json().error.message, "wrong email or password");
  for (let i = 0; i < 9; i++) await wrong();
  const tooMany = await wrong();
  assert.equal(tooMany.statusCode, 429);
  assert.equal(tooMany.json().error.code, "too_many_requests");
});

test("bad cookies are refused before any service is asked", async () => {
  const stranger = generateKeyPairSync("ed25519").privateKey;
  const expired = Math.floor(Date.now() / 1000) - 60;
  for (const token of ["", "abc", await sign({}, stranger), await sign({ exp: expired }), await sign({ iss: "x" })]) {
    const response = await get("/api/projects/CHK/tasks", { cookie: `forge_token=${token}` });
    assert.equal(response.statusCode, 401);
    assert.equal(response.json().error.code, "unauthenticated");
  }
  assert.equal((await get("/api/projects/CHK/tasks", {})).statusCode, 401);
  assert.equal(calls.length, 0);
});

test("logging out removes the cookie", async () => {
  const response = await app.inject({ method: "POST", url: "/api/logout" });
  assert.equal(response.statusCode, 204);
  assert.equal(response.cookies[0]!.value, "");
});

test("tasks become simple JSON, and filters reach Tracker", async () => {
  const response = await get("/api/projects/CHK/tasks?state=in_review&priority=high&cursor=5");
  const { tasks, nextCursor } = response.json();
  assert.equal(nextCursor, "7");
  const { key, state, priority, type, assignee, createdBy } = tasks[0];
  assert.deepEqual([key, state, priority, type, assignee], ["CHK-1", "in_review", "high", "bug", null]);
  assert.equal(createdBy.name, "Ravi");
  const { request } = calls[0]!;
  assert.equal(request.state, TaskState.IN_REVIEW);
  assert.equal(request.priority, TaskPriority.HIGH);
  assert.equal(request.pageToken, "5");
});

test("the caller's token and one correlation ID go to the services", async () => {
  const response = await get("/api/projects/CHK/tasks");
  const { headers } = calls[0]!;
  assert.equal(headers.get("authorization"), `Bearer ${cookie.split("=")[1]}`);
  assert.match(headers.get("x-correlation-id")!, /^[0-9a-f-]{36}$/);
  assert.equal(headers.get("x-correlation-id"), response.headers["x-correlation-id"]);
});

test("the task page brings everything together", async () => {
  const { task, comments, timeline } = (await get("/api/tasks/CHK-1")).json();
  assert.equal(task.assignee.name, "Meera");
  assert.equal(comments[0].visibility, "internal");
  assert.deepEqual([timeline[0].type, timeline[0].to.name, timeline[0].data.note], ["handoff", "Meera", "Go"]);
});

test("an update sends only what was given, and needs a version", async () => {
  const updated = await send("PATCH", "/api/tasks/CHK-1", { expectedVersion: 3, state: "todo", description: "" });
  assert.equal(updated.json().task.version, 4);
  const { request } = calls[0]!;
  assert.deepEqual([request.state, request.description], [TaskState.TODO, ""]);
  assert.deepEqual([request.title, request.priority], [undefined, undefined]);

  const conflict = await send("PATCH", "/api/tasks/CHK-1", { expectedVersion: 2, state: "todo" });
  assert.equal(conflict.statusCode, 409);
  assert.equal(conflict.json().error.code, "changed_by_someone_else");

  for (const body of [{ state: "todo" }, { expectedVersion: 3, state: "flying" }, { expectedVersion: 3, state: "unspecified" }]) {
    assert.equal((await send("PATCH", "/api/tasks/CHK-1", body)).statusCode, 400);
  }
  assert.equal(calls.length, 2, "bad requests do not reach Tracker");
});

test("adding a member translates the role", async () => {
  const response = await send("POST", "/api/projects/CHK/members", { memberId: "meera-id", role: "developer" });
  assert.equal(response.statusCode, 201);
  assert.equal(calls[0]!.request.role, ProjectRole.DEVELOPER);
});

test("errors are friendly and do not leak details", async () => {
  assert.equal((await get("/api/tasks/CHK-9")).statusCode, 404);
  const crash = await get("/api/tasks/boom");
  assert.equal(crash.statusCode, 500);
  assert.ok(!crash.body.includes("secret"));
  const nowhere = await get("/nowhere");
  assert.deepEqual([nowhere.statusCode, nowhere.json().error.code], [404, "not_found"]);
});

test("people stay logged in while Identity is down", async () => {
  assert.equal((await get("/api/me")).json().member.name, "Ravi");
  identityDown = true;
  assert.equal((await get("/api/projects/CHK/tasks")).statusCode, 200);
  const me = await get("/api/me");
  assert.deepEqual([me.statusCode, me.json().member.id, me.json().member.name], [200, "ravi-id", null]);
  assert.equal(keyRequests, 1, "the public key is remembered");
});

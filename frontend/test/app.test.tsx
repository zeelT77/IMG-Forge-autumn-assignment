// The real screens with a pretend gateway.

import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { ChecklistItem, Comment, Me, Milestone, Notification, Person, Reminder, Task } from "../src/api.ts";
import { App } from "../src/App.tsx";
import { makeQueryClient } from "../src/data.ts";
import { addDays, fullDay, momentAt, today } from "../src/rules.ts";

// jsdom does not know <dialog> windows yet.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.open = true;
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.open = false;
};

const ravi: Me & Person = { id: "1", name: "Ravi", avatarUrl: null, isAdmin: false, bio: "", githubUsername: null };
const meera: Me & Person = { id: "2", name: "Meera K", avatarUrl: null, isAdmin: false, bio: "Likes Go", githubUsername: "meera-k" };

let user: Me | null;
let task: Task;
let comments: Comment[];
let checklist: ChecklistItem[];
let notifications: Notification[];
let milestones: Milestone[];
let reminders: Reminder[];
let requests: { method: string; path: string; body: any }[];

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const refuse = (status: number, code: string, message: string) => answer(status, { error: { code, message } });

function gateway(method: string, path: string, body: any): Response {
  if (path === "/login") {
    if (body.password !== "right") return refuse(401, "unauthenticated", "wrong email or password");
    user = ravi;
    return answer(200, { member: user });
  }
  if (path === "/logout") {
    user = null;
    return new Response(null, { status: 204 });
  }
  if (!user) return refuse(401, "unauthenticated", "Log in to continue.");
  if (path === "/me") {
    user = { ...user, ...body };
    return answer(200, { member: user });
  }
  if (path === "/members/2") {
    return answer(200, { person: meera, projects: [{ key: "CHK", name: "Chakra", roles: ["developer"] }] });
  }
  if (path === "/projects") return answer(200, { projects: [{ key: "CHK", name: "Chakra", status: "active" }] });
  if (path === "/my-tasks") {
    const mine = task.assignee?.id === user.id && task.state !== "done";
    return answer(200, { tasks: mine ? [task] : [], toReview: !mine && task.state === "in_review" ? [task] : [] });
  }
  if (path === "/notifications") {
    return answer(200, { notifications, unread: notifications.filter((n) => !n.read).length });
  }
  if (path === "/notifications/read") {
    notifications = notifications.map((n) => (body.ids.includes(n.id) ? { ...n, read: true } : n));
    return new Response(null, { status: 204 });
  }
  if (path === "/reminders") {
    if (method === "POST") reminders = [...reminders, { id: `r${reminders.length + 1}`, ...body }];
    return answer(200, { reminders, reminder: {} });
  }
  if (path.startsWith("/reminders/")) {
    const id = path.split("/")[2];
    if (body.done) reminders = reminders.filter((r) => r.id !== id);
    else reminders = reminders.map((r) => (r.id === id ? { ...r, ...body } : r));
    return answer(200, { reminder: {} });
  }
  if (path === "/projects/CHK") return answer(200, { project: { key: "CHK" }, labels: [], milestones });
  if (path === "/projects/CHK/team") return answer(200, { weeks: [], finished: [] });
  if (path === "/projects/CHK/tasks") return answer(200, { tasks: [task], nextCursor: null });
  if (path === "/projects/CHK/members") {
    return answer(200, { members: [{ ...ravi, roles: ["mentor"] }, { ...meera, roles: ["developer"] }] });
  }
  if (method === "GET" && path === "/tasks/CHK-1") {
    return answer(200, { task, comments, timeline: [], checklist, blockedBy: [], blocks: [] });
  }
  if (body?.expectedVersion && body.expectedVersion !== task.version) {
    return refuse(409, "changed_by_someone_else", "someone changed the task");
  }
  if (path === "/tasks/CHK-1/checklist") {
    checklist = [...checklist, { id: `i${checklist.length}`, text: body.text, done: false }];
    return answer(201, { item: {} });
  }
  if (path === "/tasks/CHK-1/comments") return answer(201, { comment: {} });
  if (path === "/tasks/CHK-1/handoff") task = { ...task, assignee: meera, version: task.version + 1 };
  if (path === "/tasks/CHK-1/submit") task = { ...task, state: "in_review", version: task.version + 1 };
  if (path === "/tasks/CHK-1/request-changes") task = { ...task, state: "in_progress", version: task.version + 1 };
  if (path === "/tasks/CHK-1/approve") task = { ...task, state: "done", version: task.version + 1 };
  if (method === "PATCH") {
    const { expectedVersion, ...changes } = body;
    task = { ...task, ...changes, version: expectedVersion + 1 };
  }
  return answer(200, { task });
}

/** A pretend Chat. The tests decide what it answers and when it speaks. */
class PretendChat {
  static now: PretendChat | undefined;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  url: string;
  asked: any[] = [];

  constructor(url: string) {
    this.url = url;
    PretendChat.now = this;
    setTimeout(() => this.say({ event: "hello" }));
  }
  say = (news: object) => act(() => this.onmessage?.({ data: JSON.stringify(news) }));
  send(text: string) {
    const request = JSON.parse(text);
    this.asked.push(request);
    const ok = chatAnswers[request.do]?.(request) ?? {};
    setTimeout(() => this.say(ok.error ? { re: request.id, error: ok.error } : { re: request.id, ok }));
  }
  close() {}
  lose = (code = 1006) => act(() => this.onclose?.({ code }));
}

const said = (id: number, author: string, text: string) => ({
  id, author, text, roomId: "room-1", at: new Date(Date.UTC(2026, 11, 30, 6, id)).toISOString(), clientId: `c${id}`,
});
const projectRoom = { id: "room-1", kind: "project", key: "CHK", title: "Chakra" };
let chatAnswers: Record<string, (request: any) => any>;

beforeEach(() => {
  chatAnswers = {
    rooms: () => ({
      rooms: [{ ...projectRoom, unread: 2, mentioned: true, lastAt: "2026-12-30T06:00:00Z" }],
      people: [], online: ["1", "2"], complete: true,
    }),
    open: () => ({ room: projectRoom, messages: [said(1, "1", "Hello"), said(2, "2", "Hi @Ravi, see CHK-1")], more: false, lastRead: 1, people: [meera, ravi] }),
    send: ({ text, clientId }) => ({ message: { ...said(3, "1", text), clientId } }),
  };
  vi.stubGlobal("WebSocket", PretendChat);
  user = ravi;
  requests = [];
  comments = [];
  checklist = [];
  notifications = [];
  milestones = [];
  reminders = [];
  localStorage.clear();
  task = {
    key: "CHK-1", title: "Dark mode", description: "", acceptanceCriteria: "- A switch", state: "todo",
    priority: "high", type: "feature", createdBy: ravi, assignee: null, version: 1, reviewer: null, dueDate: null, estimate: null, labels: [],
    milestone: null, checklistDone: 0, checklistTotal: 0, openBlockers: 0, pullRequests: [],
    createdAt: "2026-12-25T10:00:00Z", updatedAt: "2026-12-25T10:00:00Z",
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = url.replace("/api", "");
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    if (init.method !== "GET") requests.push({ method: init.method!, path, body });
    return gateway(init.method!, path, body);
  });
});
afterEach(cleanup);

function open(address: string) {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <MemoryRouter initialEntries={[address]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

test("after logging in you see the page you asked for, and you can log out", async () => {
  user = null;
  const person = open("/tasks/CHK-1");
  await person.type(await screen.findByLabelText("Email"), "ravi@example.com");
  await person.type(screen.getByLabelText("Password"), "wrong{Enter}");
  expect((await screen.findByRole("alert")).textContent).toBe("wrong email or password");
  await person.clear(screen.getByLabelText("Password"));
  await person.type(screen.getByLabelText("Password"), "right{Enter}");
  await screen.findByRole("heading", { name: "Dark mode" });

  await person.click(screen.getByRole("button", { name: "Your menu, Ravi" }));
  await person.click(screen.getByRole("button", { name: "Log out" }));
  await screen.findByRole("heading", { name: "Log in to IMG Forge" });
});

test("an expired login brings back the login screen", async () => {
  const person = open("/tasks/CHK-1");
  await screen.findByRole("option", { name: "Meera K" });
  user = null;
  await person.selectOptions(screen.getByLabelText("Priority"), "low");
  await screen.findByRole("heading", { name: "Log in to IMG Forge" });
});

test("the board shows each task in its column", async () => {
  open("/projects/CHK/board");
  const card = await screen.findByRole("link", { name: "CHK-1 Dark mode" });
  expect(within(screen.getByRole("region", { name: "Todo" })).getByRole("link")).toBe(card);
  await screen.findByRole("button", { name: "New task" });
});

test("a mentor hands off, and later approves", async () => {
  const person = open("/tasks/CHK-1");
  await screen.findByRole("option", { name: "Meera K" });
  await person.selectOptions(screen.getByLabelText("Developer"), "Meera K");
  await person.type(screen.getByLabelText("Note"), "Good luck");
  await person.click(screen.getByRole("button", { name: "Hand off" }));
  await screen.findByText("Handed to Meera K");
  expect(requests[0]!.body).toEqual({ expectedVersion: 1, assigneeId: "2", note: "Good luck" });
  expect(screen.queryByRole("button", { name: "Submit for review" })).toBeNull();

  await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>("State").disabled).toBe(false));
  await person.selectOptions(screen.getByLabelText("State"), "in_review");
  const send = await screen.findByRole<HTMLButtonElement>("button", { name: "Request changes" });
  expect(send.disabled).toBe(true); // a developer must know what to change
  await person.type(screen.getByLabelText(/Note to Meera K/), "Add a test");
  await person.click(send);
  await waitFor(() => expect(task.state).toBe("in_progress"));
  await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>("State").value).toBe("in_progress"));

  await person.selectOptions(screen.getByLabelText("State"), "in_review");
  await person.type(await screen.findByLabelText(/Note to Meera K/), "Great tests.");
  await person.click(screen.getByRole("button", { name: "Approve" }));
  await waitFor(() => expect(task.state).toBe("done"));
  expect(requests.map((r) => r.path.split("/").at(-1))).toEqual([
    "handoff", "submit", "request-changes", "submit", "approve",
  ]);
  expect([requests[2]!.body.note, requests[4]!.body.note]).toEqual(["Add a test", "Great tests."]);
});

test("a developer sees only what they may do", async () => {
  user = meera;
  task = { ...task, assignee: meera };
  const person = open("/tasks/CHK-1");
  await person.click(await screen.findByRole("button", { name: "Submit for review" }));
  await screen.findByText("Submitted for review");
  for (const name of ["Approve", "Edit", "Hand off", /Internal/]) {
    expect(screen.queryByRole("button", { name })).toBeNull();
  }
});

test("saving over someone else's work is refused, and the text is kept", async () => {
  const person = open("/tasks/CHK-1");
  await person.click(await screen.findByRole("button", { name: "Edit" }));
  task = { ...task, title: "Changed by Asha", version: 2 };
  const title = screen.getByLabelText<HTMLInputElement>("Title");
  await person.clear(title);
  await person.type(title, "My title");
  await person.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByText("someone changed the task");
  expect(title.value).toBe("My title");
  expect(task.title).toBe("Changed by Asha");
  // Trying again must not slip through with the newer version.
  await person.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(requests).toHaveLength(2));
  expect(requests[1]!.body.expectedVersion).toBe(1);
});

test("internal comments are sent as internal, with mentions", async () => {
  const person = open("/tasks/CHK-1");
  await person.click(await screen.findByRole("button", { name: /Internal/ }));
  await person.type(screen.getByLabelText(/Add an internal comment/), "@Ravi help @Meera{Control>}{Enter}{/Control}");
  await waitFor(() => expect(requests).toHaveLength(1));
  // Meera cannot read internal comments, so she is not mentioned.
  expect(requests[0]!.body).toEqual({ body: "@Ravi help @Meera", visibility: "internal", mentionedMemberIds: ["1"] });
});

test("a half-written comment survives, and an internal one never becomes public", async () => {
  const person = open("/tasks/CHK-1");
  await person.click(await screen.findByRole("button", { name: /Internal/ }));
  await person.type(screen.getByLabelText(/Add an internal comment/), "Between us");
  await person.click(screen.getByRole("button", { name: /^Comments/ }));
  expect(screen.getByLabelText<HTMLTextAreaElement>(/Add a comment/).value).toBe("");
  cleanup();

  const again = open("/tasks/CHK-1");
  await again.click(await screen.findByRole("button", { name: /Internal/ }));
  expect(screen.getByLabelText<HTMLTextAreaElement>(/Add an internal comment/).value).toBe("Between us");
  await again.click(screen.getByRole("button", { name: "Your menu, Ravi" }));
  await again.click(screen.getByRole("button", { name: "Log out" }));
  await screen.findByRole("heading", { name: "Log in to IMG Forge" });
  expect(JSON.stringify(localStorage)).not.toContain("Between us");
});

test("the criteria become a checklist with one click", async () => {
  task = { ...task, acceptanceCriteria: "- A switch\n- It is **remembered**" };
  const person = open("/tasks/CHK-1");
  await person.click(await screen.findByRole("button", { name: /Make a checklist/ }));
  await screen.findByRole("checkbox", { name: "It is remembered" });
  expect(checklist.map((i) => i.text)).toEqual(["A switch", "It is remembered"]);
});

test("Today shows the next step, and only for what can go on", async () => {
  user = meera;
  task = { ...task, assignee: meera };
  const person = open("/");
  await person.click(await screen.findByRole("button", { name: "Start" }));
  await screen.findByRole("button", { name: "Submit" });
  expect(requests[0]!.body).toEqual({ expectedVersion: 1, state: "in_progress" });
  cleanup();

  task = { ...task, state: "todo", openBlockers: 1 };
  open("/");
  await screen.findByRole("region", { name: "Can't continue yet" });
  expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
});

test("the developer sees that the work was approved", async () => {
  user = meera;
  task = { ...task, assignee: meera, state: "in_review" };
  open("/tasks/CHK-1");
  await screen.findByText(/Waiting for a mentor to review/);
  cleanup();

  task = { ...task, state: "done" };
  notifications = [{
    id: "n1", type: "approved", actor: ravi, taskKey: "CHK-1", taskTitle: "Dark mode", text: "Great tests.",
    read: false, createdAt: "2026-12-25T10:00:00Z",
  }];
  const person = open("/inbox");
  await person.click(await screen.findByRole("link", { name: /Ravi approved your work/ }));
  await screen.findByText("Approved and done");
  expect(requests[0]!.body).toEqual({ ids: ["n1"] });
});

test("shortcuts work, but not while someone is typing", async () => {
  const person = open("/projects/CHK/board");
  await screen.findByRole("button", { name: "New task" });
  await person.keyboard("c");
  const title = await screen.findByLabelText<HTMLInputElement>("Title");
  await person.type(title, "cg?m");
  expect(title.value).toBe("cg?m");
  await person.click(screen.getByRole("button", { name: "Cancel" }));
  await person.keyboard("gi");
  await screen.findByText(/Nothing here yet/);
  await person.keyboard("?");
  await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
});

test("the menu with your photo opens your settings, and closes by itself", async () => {
  const person = open("/projects/CHK/board");
  const button = await screen.findByRole("button", { name: "Your menu, Ravi" });
  await person.click(button);
  await person.keyboard("{Escape}");
  expect(screen.queryByRole("link", { name: "Your profile" })).toBeNull();
  expect(document.activeElement).toBe(button);

  await person.click(button);
  await person.click(screen.getByRole("heading", { name: /Board/ })); // somewhere else on the page
  expect(screen.queryByRole("link", { name: "Your profile" })).toBeNull();

  await person.click(button);
  await person.click(screen.getByRole("link", { name: "Appearance" }));
  await person.click(await screen.findByRole("radio", { name: /Dark/ }));
  expect(document.documentElement.dataset.theme).toBe("dark");
  await person.click(screen.getByRole("link", { name: "Profile" }));
  expect((await screen.findByLabelText<HTMLInputElement>("Name")).value).toBe("Ravi");
});

test("a name opens a card about the person", async () => {
  task.assignee = meera;
  const person = open("/tasks/CHK-1");
  const name = await screen.findByRole("button", { name: "Meera K" });
  await person.click(name);
  const card = await screen.findByRole("dialog", { name: "Meera K" });
  await within(card).findByText("Likes Go");
  expect(within(card).getByRole("link", { name: "meera-k on GitHub" }).getAttribute("href")).toBe("https://github.com/meera-k");
  expect(within(card).getByText("Developer")).toBeTruthy();
  await person.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(name);

  // Pointing is enough too, and the card goes away with the mouse.
  await person.unhover(name);
  await person.hover(name);
  await screen.findByRole("dialog", { name: "Meera K" });
  await person.unhover(name);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await person.click(name);
  await person.click(within(screen.getByRole("dialog")).getByRole("link", { name: "Chakra" }));
  await screen.findByRole("region", { name: "Todo" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("the calendar shows everyone's tasks and milestones, and can be narrowed down", async () => {
  task = { ...task, dueDate: "2026-12-30", assignee: meera };
  milestones = [{ id: "m1", name: "Final demo", dueDate: "2027-01-05", tasksDone: 1, tasksTotal: 4 }];
  const person = open("/?day=2026-12-30");
  const planner = await screen.findByRole("region", { name: "Calendar and reminders" });
  const inside = within(planner);
  await inside.findByRole("link", { name: /^Dark mode/ });
  expect(inside.getByRole("button", { pressed: true, name: /^Wednesday/ }).getAttribute("title")).toBe("Dark mode");

  // The milestone already waits under "After that". On its own day it says how far it is.
  await person.click(inside.getByRole("button", { name: "Next month" }));
  await person.click(inside.getByRole("button", { name: /January 5, milestones: 1$/ }));
  const demo = inside.getByRole("link", { name: /Final demo/ });
  expect(demo.getAttribute("href")).toBe("/projects/CHK/list?milestone=m1");
  expect(demo.textContent).toMatch(/1 of 4 done/);

  await person.click(inside.getByRole("button", { name: "Month before" }));
  await person.click(inside.getByRole("button", { name: /December 30, tasks due: 1/ }));
  inside.getByRole("link", { name: /^Dark mode/ });
  await person.click(inside.getByRole("button", { name: "My tasks" })); // it is Meera's
  expect(inside.queryByRole("link", { name: /^Dark mode/ })).toBeNull();
  await person.click(inside.getByRole("button", { name: "Today" }));
  expect(inside.getByRole("button", { pressed: true, name: new RegExp(`^${fullDay(today())}`) })).toBeTruthy();
});

test("your profile and your color are kept", async () => {
  const person = open("/settings/profile");
  await person.type(await screen.findByLabelText(/About you/), "Likes Rust");
  await person.type(screen.getByLabelText("GitHub username"), "ravi-k");
  await person.click(screen.getByRole("button", { name: "Save profile" }));
  await screen.findByRole("link", { name: "ravi-k on GitHub" });
  expect(requests).toEqual([
    { method: "PATCH", path: "/me", body: { name: "Ravi", avatarUrl: "", bio: "Likes Rust", githubUsername: "ravi-k" } },
  ]);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save profile" }).disabled).toBe(true);

  await person.click(screen.getByRole("link", { name: "Appearance" }));
  await person.click(await screen.findByRole("radio", { name: "Purple" }));
  expect(document.documentElement.dataset.accent).toBe("purple");
  expect(localStorage.getItem("forge.accent")).toBe("purple");
});

test("a reminder is added from the calendar, and ticked off", async () => {
  const person = open("/");
  const planner = await screen.findByRole("region", { name: "Calendar and reminders" });
  const tomorrow = addDays(today(), 1);
  // The arrow keys walk through the days.
  within(planner).getByRole("button", { pressed: true }).focus();
  await person.keyboard("{ArrowRight}");
  expect(document.activeElement!.getAttribute("aria-label")).toBe(fullDay(tomorrow));

  await person.click(within(planner).getByRole("button", { name: "Add reminder" }));
  const dialog = screen.getByRole("dialog", { name: "New reminder" });
  await person.type(within(dialog).getByLabelText("Remind me to"), "Ask Ravi about the demo");
  expect(within(dialog).getByLabelText<HTMLInputElement>("Day").value).toBe(tomorrow);
  await person.click(within(dialog).getByRole("button", { name: "Add reminder" }));

  const tick = await within(planner).findByRole("checkbox", { name: "Done: Ask Ravi about the demo" });
  expect(requests[0]!.body).toEqual({ text: "Ask Ravi about the demo", remindAt: momentAt(tomorrow, "09:00") });
  expect(within(planner).getByRole("button", { name: `${fullDay(tomorrow)}, reminders: 1` })).toBeTruthy();
  await person.click(tick);
  await waitFor(() => expect(within(planner).queryByRole("checkbox")).toBeNull());
  expect(requests[1]).toEqual({ method: "PATCH", path: "/reminders/r1", body: { done: true } });
});

test("a reminder whose time has come shows up on any page", async () => {
  reminders = [
    { id: "r1", text: "Stand-up", remindAt: new Date(Date.now() - 60_000).toISOString() },
    { id: "r2", text: "Much later", remindAt: new Date(Date.now() + 86_400_000).toISOString() },
  ];
  const person = open("/projects/CHK/board");
  const alert = await screen.findByRole("region", { name: "Reminder" });
  expect(within(alert).getByText("Stand-up")).toBeTruthy();
  await person.click(within(alert).getByRole("button", { name: "In one hour" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Reminder" })).toBeNull());
  const wait = Date.parse(requests[0]!.body.remindAt) - Date.now();
  expect(Math.round(wait / 60_000)).toBe(60);
});

test("a reminder cannot be set for a time that is over", async () => {
  const person = open("/");
  await screen.findByRole("region", { name: "Calendar and reminders" });
  await person.keyboard("r");
  const dialog = await screen.findByRole("dialog", { name: "New reminder" });
  await person.type(within(dialog).getByLabelText("Remind me to"), "Travel in time");
  fireEvent.change(within(dialog).getByLabelText("Day"), { target: { value: "2020-01-01" } });
  await person.click(within(dialog).getByRole("button", { name: "Add reminder" }));
  expect(within(dialog).getByRole("alert").textContent).toMatch(/already over/);
  expect(requests).toEqual([]);
});

test("a pull request shows its checks, and a mentor is warned about failed ones", async () => {
  const pr = {
    number: 12, title: "Add dark mode", url: "https://github.com/img/chakra/pull/12", branch: "chk-1-dark-mode",
    author: "meera-gh", state: "open" as const,
    checks: [{ name: "CI", state: "failed" as const, url: "https://github.com/img/chakra/actions/runs/1" }],
  };
  task = { ...task, assignee: meera, state: "in_review", pullRequests: [pr] };
  open("/tasks/CHK-1");
  const pulls = within(await screen.findByRole("region", { name: "Pull requests" }));
  expect(pulls.getByRole("link", { name: "#12 Add dark mode" }).getAttribute("href")).toBe(pr.url);
  expect(pulls.getByRole("link", { name: "CI failed" }).getAttribute("href")).toBe(pr.checks[0]!.url);
  expect(screen.getByText("The checks failed on #12.")).toBeTruthy();
  // It is only a warning. The person decides.
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Approve" }).disabled).toBe(false);
});

test("unread messages show in the sidebar, and opening the room clears them", async () => {
  const person = open("/");
  const link = await screen.findByRole("link", { name: /Chat 2 ?unread/ });
  await person.click(link);
  await person.click(await screen.findByRole("link", { name: /Chakra.*2 ?unread, you are mentioned/ }));

  const messages = within(await screen.findByRole("log", { name: "Messages" }));
  await messages.findByText("Hello");
  expect(messages.getByText("New")).toBeTruthy();
  expect(messages.getByRole("link", { name: "CHK-1" }).getAttribute("href")).toBe("/tasks/CHK-1");
  await screen.findByText("2 of 2 online");
  await screen.findByRole("link", { name: "Chat" });
  expect(PretendChat.now!.asked).toContainEqual(expect.objectContaining({ do: "read", roomId: "room-1", messageId: 2 }));
});

test("writing a message, with typing and a mention", async () => {
  const person = open("/chat/project/CHK");
  const messages = within(await screen.findByRole("log", { name: "Messages" }));
  await messages.findByText("Hello");
  const chat = PretendChat.now!;
  chat.say({ event: "typing", roomId: "room-1", memberId: "2" });
  await screen.findByText("Meera K is typing…");

  const box = screen.getByLabelText("Your message");
  await person.type(box, "Thanks @me{Tab}!");
  fireEvent.keyDown(box, { key: "Enter", shiftKey: true }); // a new line, not sending
  expect(chat.asked.some((r) => r.do === "send")).toBe(false);
  fireEvent.keyDown(box, { key: "Enter" });
  expect((box as HTMLTextAreaElement).value).toBe("");
  const sent = chat.asked.find((r) => r.do === "send");
  expect(sent).toMatchObject({ roomId: "room-1", text: "Thanks @Meera K !", mentions: ["2"] });
  expect(chat.asked.filter((r) => r.do === "typing").length).toBe(1);
  await waitFor(() => expect(messages.queryByText("Sending…")).toBeNull());

  // The same message also comes as news. It must not appear twice.
  chat.say({ event: "message", room: projectRoom, message: { ...said(3, "1", sent.text), clientId: sent.clientId }, author: ravi, mentionsYou: false, follow: true });
  chat.say({ event: "message", room: projectRoom, message: said(4, "2", "Done"), author: meera, mentionsYou: false, follow: true });
  await messages.findByText("Done");
  expect(messages.getAllByText(/Thanks/).length).toBe(1);
  expect(screen.queryByText("Meera K is typing…")).toBeNull();
});

test("without a connection a message is kept, and can be sent again", async () => {
  const person = open("/chat/project/CHK");
  await screen.findByText("Hello");
  PretendChat.now!.lose();
  await screen.findByText("Not connected to chat. Trying again…");
  await person.type(screen.getByLabelText("Your message"), "Are you there?{Enter}");
  await screen.findByText(/Not sent/);

  await act(() => window.dispatchEvent(new Event("online")));
  await waitFor(() => expect(screen.queryByText("Not connected to chat. Trying again…")).toBeNull());
  await person.click(screen.getByRole("button", { name: "Send again" }));
  await waitFor(() => expect(screen.queryByText(/Not sent/)).toBeNull());
  expect(screen.getAllByText("Are you there?").length).toBe(1);
});

test("when Chat says that the login ended, the login screen comes back", async () => {
  open("/chat");
  await screen.findByRole("link", { name: /Chakra.*unread/ });
  user = null;
  PretendChat.now!.lose(4401);
  await screen.findByRole("heading", { name: "Log in to IMG Forge" });
});

test("a task has a chat next to its comments", async () => {
  chatAnswers.open = (request) =>
    request.kind === "task" && request.key === "CHK-1"
      ? { room: { ...projectRoom, kind: "task", key: "CHK-1" }, messages: [said(1, "2", "In Settings?")], more: false, lastRead: 0, people: [meera] }
      : { error: { code: "not_found", message: "no" } };
  const person = open("/tasks/CHK-1");
  await person.click(await screen.findByRole("button", { name: "Chat" }));
  await screen.findByText("In Settings?");
  expect(screen.queryByLabelText("Add a comment")).toBeNull();
});

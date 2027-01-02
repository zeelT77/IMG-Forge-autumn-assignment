import { afterEach, beforeEach, describe as group, expect, test, vi } from "vitest";

import type { Activity, CheckState, Me, Person, ProjectMember, PullRequest, Task } from "../src/api.ts";
import { matches } from "../src/components/Filters.tsx";
import {
  accessIn,
  addDays,
  branchName,
  checksOf,
  clock,
  dayOf,
  daysUntil,
  isDay,
  describe,
  due,
  initials,
  listItems,
  mentionedIn,
  momentAt,
  monthDays,
  moveMonth,
  outsider,
  piecesOf,
  statesFor,
  warningAbout,
} from "../src/rules.ts";

const member = (id: string, name: string, ...roles: ProjectMember["roles"]): ProjectMember => ({ id, name, roles });
const members = [member("1", "Ravi", "mentor"), member("2", "Meera K", "developer"), member("3", "Omar A", "developer")];
const me = (id: string, isAdmin = false): Me => ({ id, name: "", avatarUrl: null, isAdmin, bio: "", githubUsername: null });
const task = (changes: Partial<Task>) => ({ state: "todo", assignee: { id: "2", name: "Meera K" }, ...changes }) as Task;

group("which states a person can choose", () => {
  const choose = (who: Me, t: Task) => statesFor(t, who, accessIn(who, members));

  test("a mentor can choose everything except Done, which needs an approval", () => {
    expect(choose(me("1"), task({}))).toEqual(["backlog", "todo", "in_progress", "in_review", "blocked", "cancelled"]);
  });
  test("nobody can review a task that has no assignee", () => {
    expect(choose(me("1"), task({ assignee: null }))).not.toContain("in_review");
  });
  test("a developer moves only their own tasks", () => {
    expect(choose(me("2"), task({}))).toEqual(["todo", "in_progress", "in_review", "blocked"]);
    expect(choose(me("3"), task({}))).toEqual(["todo"]);
    expect(choose(me("2"), task({ state: "done" }))).toEqual(["done"]);
  });
  test("an admin does not need to be a member", () => {
    expect(accessIn(me("9", true), members).manage).toBe(true);
    expect(accessIn(me("9"), members).manage).toBe(false);
  });
});

test("mentions are found by full name, or by first name if it is clear", () => {
  expect(mentionedIn("Hi @Meera K and @ravi!", members)).toEqual(["1", "2"]);
  expect(mentionedIn("Hi @Meera, look", members)).toEqual(["2"]);
  expect(mentionedIn("Hi @Meeraa and ravi, mail me@ravine.in", members)).toEqual([]);
  const two = [...members, member("4", "Meera S", "developer")];
  expect(mentionedIn("Hi @Meera", two)).toEqual([]);
  expect(mentionedIn("Hi @Meera S", two)).toEqual(["4"]);
});

test("the timeline speaks in sentences", () => {
  const line = (a: Partial<Activity>) => describe({ data: {}, from: null, to: null, ...a } as Activity);
  const to = { id: "2", name: "Meera K" };
  expect(line({ type: "handoff", to })).toBe("handed the task to Meera K");
  expect(line({ type: "handoff", to, from: { id: "3", name: "Omar A" } })).toBe("handed the task from Omar A to Meera K");
  expect(line({ type: "state_changed", data: { from: "todo", to: "in_review" } })).toBe("moved the task from Todo to In review");
  expect(line({ type: "estimate_changed", data: { from: "", to: "3" } })).toBe("set the estimate to 3");
  expect(line({ type: "milestone_changed", data: { from: "Demo", to: "Final" } })).toBe("changed the milestone from Demo to Final");
  expect(line({ type: "due_date_changed", data: { from: "2026-12-30", to: "" } })).toBe("removed the due date");
  expect(line({ type: "reviewer_changed", to })).toBe("asked Meera K to review");
  expect(line({ type: "something_new" })).toBe("something new");
});

test("what GitHub did reads like a sentence", () => {
  const line = (type: string, data: Record<string, string>) => {
    const a = { type, data } as unknown as Activity;
    return `${outsider(a)} ${describe(a)}`;
  };
  const by = { number: "12", title: "Dark mode", by: "meera-gh" };
  expect(line("pull_request_opened", by)).toBe("meera-gh opened pull request #12: Dark mode");
  const robot = { number: "12", by: "github-actions[bot]", verdict: "commented" };
  expect(line("github_review", { ...robot, note: "## AI review\n\nFine" })).toBe("The AI review read pull request #12");
  expect(line("github_review", robot)).toBe("github-actions[bot] reviewed pull request #12 on GitHub");
  expect(line("github_review", { ...by, verdict: "changes_requested" })).toBe(
    "meera-gh asked for changes in pull request #12 on GitHub",
  );
  expect(line("ci_failed", { number: "12", name: "CI" })).toBe("GitHub ran the checks. CI failed");
});

test("the worst check counts, and only for open pull requests", () => {
  const pr = (number: number, state: PullRequest["state"], ...checks: CheckState[]) =>
    ({ number, state, checks: checks.map((c) => ({ state: c })) }) as PullRequest;
  expect(checksOf(pr(1, "open", "passed", "failed", "running"))).toBe("failed");
  expect(checksOf(pr(1, "open", "passed", "cancelled"))).toBe("passed");
  expect(checksOf(pr(1, "open"))).toBeUndefined();
  const warn = (...pullRequests: PullRequest[]) => warningAbout(task({ pullRequests }));
  expect(warn(pr(1, "closed", "failed"), pr(2, "open", "passed"))).toBeUndefined();
  expect(warn(pr(2, "open", "running"))).toBe("The checks on #2 are still running.");
});

test("chat finds task keys, names and addresses, and nothing else", () => {
  const people = [{ id: "2", name: "Meera K" }, { id: "3", name: "R.J (x)" }] as Person[];
  const found = (text: string) =>
    piecesOf(text, ["CHK", "NB"], people).filter((p) => p.kind !== "text").map((p) => `${p.kind} ${p.text}`);
  expect(found("see chk-12, UTF-8 and XCHK-1 or NB-3a")).toEqual(["task CHK-12"]);
  expect(found("@Meera K, @meera and me@meera.in, @Meerab")).toEqual(["name @Meera K", "name @meera"]);
  expect(found("@R.J (x) wrote (https://x.org/a?b=1).")).toEqual(["name @R.J (x)", "address https://x.org/a?b=1"]);
  expect(found("https://x.org/CHK-1")).toEqual(["address https://x.org/CHK-1"]);
  expect(found("javascript:alert(1) <b>hi</b>")).toEqual([]);
  expect(piecesOf("a CHK-1 b", ["CHK"], []).map((p) => p.text).join("")).toBe("a CHK-1 b");
  expect(piecesOf("CHK-1 @x", [], []).map((p) => p.kind)).toEqual(["text"]);
});

test("initials", () => {
  expect(["Ravi", "Meera K", "", "Anna Maria Lee"].map(initials)).toEqual(["RA", "MK", "?", "AL"]);
});

group("due dates", () => {
  // Late in the evening, when it is already tomorrow in some places and still today in others.
  beforeEach(() => void vi.useFakeTimers({ now: new Date(2026, 11, 25, 23, 30) }));
  afterEach(() => void vi.useRealTimers());

  test("count whole days here, not in London", () => {
    expect(["2026-12-25", "2026-12-26", "2026-12-24", "2027-01-01"].map(daysUntil)).toEqual([0, 1, -1, 7]);
  });
  test("stand out only while the task is open", () => {
    const look = (dueDate: string | null, state: Task["state"] = "todo") => due({ dueDate, state });
    expect(look(null)).toBeNull();
    expect(look("2026-12-25")).toEqual({ text: "Due today", tone: "soon" });
    expect(look("2026-12-24")).toEqual({ text: "1 day late", tone: "late" });
    expect(look("2026-12-20")?.text).toBe("5 days late");
    expect(look("2026-12-20", "done")?.tone).toBe("");
  });
  test("can be filtered", () => {
    const fits = (dueDate: string | null, wanted: string, state = "todo") =>
      matches(task({ dueDate, labels: [], state: state as Task["state"] }), (name) => (name === "due" ? wanted : ""));
    expect([fits("2026-12-24", "late"), fits("2026-12-25", "late"), fits("2026-12-24", "late", "done")]).toEqual([true, false, false]);
    expect([fits("2026-12-25", "week"), fits("2027-01-01", "week"), fits("2027-01-02", "week")]).toEqual([true, true, false]);
    expect([fits(null, "none"), fits("2026-12-25", "none"), fits(null, "late")]).toEqual([true, false, false]);
  });
});

test("branch names start with the key and are safe for Git", () => {
  const name = (title: string) => branchName({ key: "CHK-9", title });
  expect(name("Dark mode for the noticeboard!")).toBe("chk-9-dark-mode-for-the-noticeboard");
  expect(name("  Fix: café -- `rm -rf /` ~^:?*[ ")).toBe("chk-9-fix-cafe-rm-rf");
  expect(name("हिन्दी")).toBe("chk-9");
  expect(name("a very long title ".repeat(10)).length).toBeLessThanOrEqual(50);
});

test("acceptance criteria can become a checklist", () => {
  expect(listItems("Must:\n- Works on a phone\n* [ ] Has a test\n2. Is **fast**\nNot this")).toEqual([
    "Works on a phone",
    "Has a test",
    "Is **fast**",
  ]);
  expect(listItems("Just a sentence - with a dash")).toEqual([]);
});

test("a month is shown in whole weeks that start on Monday", () => {
  const december = monthDays("2026-12"); // the 1st is a Tuesday
  expect([december[0], december.at(-1), december.length]).toEqual(["2026-11-30", "2027-01-03", 35]);
  expect(monthDays("2027-02")).toHaveLength(28); // exactly four weeks
  expect(monthDays("2028-02")).toContain("2028-02-29");
  for (let month = "2026-01"; month < "2031-01"; month = moveMonth(month, 1)) {
    const days = monthDays(month);
    expect(new Set(days).size).toBe(days.length);
    expect(new Date(`${days[0]}T00:00:00`).getDay()).toBe(1);
  }
  expect([moveMonth("2026-12", 1), moveMonth("2027-01", -1)]).toEqual(["2027-01", "2026-12"]);
});

test("a reminder's day and time survive the trip through UTC", () => {
  for (const [day, time] of [["2026-12-31", "23:59"], ["2027-01-01", "00:00"], ["2026-06-15", "09:05"]] as const) {
    const moment = momentAt(day, time);
    expect(moment).toMatch(/Z$/);
    expect([dayOf(moment), clock(moment)]).toEqual([day, time]);
  }
  expect([addDays("2026-12-31", 1), addDays("2027-03-01", -1)]).toEqual(["2027-01-01", "2027-02-28"]);
  expect(["2028-02-29", "2026-02-30", "2026-13-01", "soon"].map(isDay)).toEqual([true, false, false, false]);
});

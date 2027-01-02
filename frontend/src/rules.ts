// Names, orders and permissions. The permissions only decide which buttons to
// show. Tracker checks every request again, so nothing here protects anything.

import { api, type Person, type Activity, type Me, type Notification, type Priority, type ProjectMember, type PullRequest, type Role, type State, type Task, type TaskType } from "./api.ts";

export const STATES: Record<State, string> = {
  backlog: "Backlog",
  todo: "Todo",
  in_progress: "In progress",
  in_review: "In review",
  blocked: "Blocked",
  done: "Done",
  cancelled: "Cancelled",
};

export const PRIORITIES: Record<Priority, string> = { urgent: "Urgent", high: "High", medium: "Medium", low: "Low" };
export const TYPES: Record<TaskType, string> = { feature: "Feature", bug: "Bug", chore: "Chore", docs: "Docs" };

export const ROLES: Record<Role, string> = { mentor: "Mentor", developer: "Developer" };
export const roleNames = (roles: Role[]) => roles.map((role) => ROLES[role]).join(", ");

export const ESTIMATES: Record<number, string> = {
  1: "1, a few minutes",
  2: "2, an hour or two",
  3: "3, half a day",
  5: "5, a day or two",
  8: "8, most of a week",
};
export const LABEL_COLORS = ["gray", "red", "orange", "yellow", "green", "teal", "blue", "purple"];

export const keysOf = <K extends string>(record: Record<K, string>) => Object.keys(record) as K[];

const DEVELOPER_STATES: State[] = ["todo", "in_progress", "in_review", "blocked"];

export interface Access {
  /** Mentor of the project, or admin. */
  manage: boolean;
}

export const isOpen = (task: Pick<Task, "state">) => task.state !== "done" && task.state !== "cancelled";

export function accessIn(me: Me, members: ProjectMember[] | undefined): Access {
  const roles = members?.find((m) => m.id === me.id)?.roles ?? [];
  return { manage: me.isAdmin || roles.includes("mentor") };
}

/** The states this person may choose for a task, including the one it is in. */
export function statesFor(task: Task, me: Me, access: Access): State[] {
  const options = access.manage
    ? keysOf(STATES).filter((s) => s !== "done" && (s !== "in_review" || task.assignee))
    : task.assignee?.id === me.id && [...DEVELOPER_STATES, "backlog"].includes(task.state)
      ? DEVELOPER_STATES
      : [];
  return keysOf(STATES).filter((s) => s === task.state || options.includes(s));
}

/** Done needs an approval, and In review has its own call. The rest are plain edits. */
export function moveTask(task: Task, to: State): Promise<Task> {
  if (to === "done") return api.approve(task);
  if (to === "in_review") return api.submit(task);
  return api.updateTask(task, { state: to });
}

/** One line of the timeline, without the name of the person who did it. */
export function describe(a: Activity): string {
  /** "set the due date to 5 Jan", "changed it from ... to ...", or "removed it". */
  const changed = (what: string, show = (value: string) => value) => {
    const { from = "", to = "" } = a.data;
    if (!to) return `removed the ${what}`;
    return from ? `changed the ${what} from ${show(from)} to ${show(to)}` : `set the ${what} to ${show(to)}`;
  };
  const word = (names: Record<string, string>, key = "") => names[key] ?? key;
  switch (a.type) {
    case "created":
      return "created the task";
    case "handoff":
      return a.from ? `handed the task from ${a.from.name} to ${a.to?.name}` : `handed the task to ${a.to?.name}`;
    case "state_changed":
      return `moved the task from ${word(STATES, a.data.from)} to ${word(STATES, a.data.to)}`;
    case "priority_changed":
      return `changed the priority from ${word(PRIORITIES, a.data.from)} to ${word(PRIORITIES, a.data.to)}`;
    case "type_changed":
      return `changed the type from ${word(TYPES, a.data.from)} to ${word(TYPES, a.data.to)}`;
    case "due_date_changed":
      return changed("due date", day);
    case "estimate_changed":
      return changed("estimate");
    case "milestone_changed":
      return changed("milestone");
    case "labels_changed":
      return a.data.to ? `set the labels to ${a.data.to}` : "removed the labels";
    case "reviewer_changed":
      return a.to ? `asked ${a.to.name} to review` : "removed the reviewer";
    case "blocker_added":
      return `made this wait for ${a.data.task}`;
    case "blocker_removed":
      return `stopped this waiting for ${a.data.task}`;
    case "changes_requested":
      return "requested changes";
    case "edited":
      return `edited the ${a.data.fields}`;
    case "approved":
      return "approved the task";
    case "pull_request_opened":
      return `opened pull request #${a.data.number}: ${a.data.title}`;
    case "pull_request_ready":
      return `marked pull request #${a.data.number} as ready for review`;
    case "pull_request_merged":
      return `merged pull request #${a.data.number}`;
    case "pull_request_closed":
      return `closed pull request #${a.data.number} without merging it`;
    case "pull_request_reopened":
      return `opened pull request #${a.data.number} again`;
    case "github_review":
      if (isAiReview(a)) return `read pull request #${a.data.number}`;
      return `${word(VERDICTS, a.data.verdict)} pull request #${a.data.number} on GitHub`;
    case "ci_passed":
      return `ran the checks. ${a.data.name} passed`;
    case "ci_failed":
      return `ran the checks. ${a.data.name} failed`;
    default: // a newer Tracker may send types we don't know yet
      return a.type.replaceAll("_", " ");
  }
}

const VERDICTS = { approved: "approved", changes_requested: "asked for changes in", commented: "reviewed" };

/** ai/forge_agents/review.py writes it, under the name that GitHub gives its own jobs. */
export const isAiReview = (a: Activity): boolean =>
  a.type === "github_review" && a.data.by === "github-actions[bot]" && !!a.data.note?.startsWith("## AI review");

/** Who did something that no member of Forge did: a GitHub name, GitHub itself, or Forge. */
export function outsider(a: Activity): string {
  if (isAiReview(a)) return "The AI review";
  if (a.data.by) return a.data.by;
  return a.type.startsWith("ci_") ? "GitHub" : "Forge";
}

/** One word for all checks of a pull request: the worst one counts. */
export function checksOf(pr: PullRequest): "failed" | "running" | "passed" | undefined {
  return (["failed", "running", "passed"] as const).find((state) => pr.checks.some((c) => c.state === state));
}

/** What a mentor should know about the tests before approving. */
export function warningAbout(task: Task): string | undefined {
  const open = task.pullRequests.filter((pr) => pr.state === "open" || pr.state === "draft");
  const numbers = (state: string) => open.filter((pr) => checksOf(pr) === state).map((pr) => `#${pr.number}`);
  if (numbers("failed").length) return `The checks failed on ${numbers("failed").join(" and ")}.`;
  if (numbers("running").length) return `The checks on ${numbers("running").join(" and ")} are still running.`;
  return undefined;
}

/** Finds the people written as @Name. "@Meera" is enough if there is only one Meera. */
export function mentionedIn(text: string, members: Person[]): string[] {
  const lower = text.toLowerCase();
  const has = (name: string) => {
    const at = lower.indexOf(`@${name.toLowerCase()}`);
    const next = lower[at + name.length + 1];
    return at >= 0 && !(next && /[\p{L}\p{N}]/u.test(next));
  };
  const first = (m: Person) => m.name.split(" ")[0] ?? m.name;
  return members
    .filter((m) => has(m.name) || (has(first(m)) && members.filter((o) => first(o) === first(m)).length === 1))
    .map((m) => m.id);
}

export interface Piece {
  kind: "text" | "address" | "task" | "name";
  text: string;
}

/** Finds web addresses, task keys of these projects, and @names in a chat message. */
export function piecesOf(text: string, projects: string[], people: Person[]): Piece[] {
  const escape = (words: string[]) =>
    words.filter(Boolean).sort((a, b) => b.length - a.length).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const names = escape(people.flatMap((p) => [p.name, p.name.split(" ")[0] ?? ""]));
  const keys = escape(projects);
  const never = "(?!)";
  const pattern = new RegExp(
    [
      `(?<address>https?://[^\\s<>"]*[^\\s<>".,;:!?)\\]}'])`,
      `(?<task>(?<![\\p{L}\\p{N}-])${keys ? `(?:${keys})-\\d{1,9}` : never}(?![\\p{L}\\p{N}]))`,
      `(?<name>(?<![\\p{L}\\p{N}])${names ? `@(?:${names})` : never}(?![\\p{L}\\p{N}]))`,
    ].join("|"),
    "giu",
  );
  const pieces: Piece[] = [];
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > end) pieces.push({ kind: "text", text: text.slice(end, match.index) });
    const { address, task } = match.groups!;
    if (address) pieces.push({ kind: "address", text: address });
    else if (task) pieces.push({ kind: "task", text: task.toUpperCase() });
    else pieces.push({ kind: "name", text: match[0] });
    end = match.index + match[0].length;
  }
  if (end < text.length) pieces.push({ kind: "text", text: text.slice(end) });
  return pieces;
}

export const timeOf = (iso: string): string =>
  new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

/** "Today", "Yesterday" or the date, for the line between two days. */
export function dayName(iso: string): string {
  const date = new Date(iso);
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (date.toDateString() === new Date().toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  const thisYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, {
    weekday: "long", day: "numeric", month: "long", ...(thisYear ? {} : { year: "numeric" }),
  });
}

export function initials(name: string): string {
  const words = name.trim().split(/\s+/);
  const letters = words.length > 1 ? words[0]!.charAt(0) + words.at(-1)!.charAt(0) : name.trim().slice(0, 2);
  return letters.toUpperCase() || "?";
}

/** One of eight colors, always the same one for the same person or project. */
export function toneOf(id: string): string {
  let sum = 7;
  for (const letter of id) sum = (sum * 31 + letter.charCodeAt(0)) >>> 0;
  return `tone-${sum % 8}`;
}

export function when(iso: string): string {
  const date = new Date(iso);
  const sameDay = date.toDateString() === new Date().toDateString();
  return date.toLocaleString(undefined, {
    ...(sameDay ? {} : { month: "short", day: "numeric" }),
    hour: "2-digit",
    minute: "2-digit",
  });
}

// ---- Days without a time, such as due dates ----

const pad = (n: number) => String(n).padStart(2, "0");
const isoDay = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
/** Midnight here. new Date("2026-12-30") would be midnight in London. */
const localDay = (iso: string) => new Date(`${iso}T00:00:00`);

export const today = () => isoDay(new Date());

export const isLate = (task: Pick<Task, "state" | "dueDate">) =>
  isOpen(task) && !!task.dueDate && task.dueDate < today();

/** Is this a real day? "2026-02-30" is not. */
export const isDay = (text: string) => /^20\d\d-\d\d-\d\d$/.test(text) && isoDay(localDay(text)) === text;

export function addDays(iso: string, days: number): string {
  const date = localDay(iso);
  date.setDate(date.getDate() + days);
  return isoDay(date);
}

// Between a moment, which is the same everywhere, and the day and time on the clock here.
export const dayOf = (moment: string) => isoDay(new Date(moment));
/** Always like 09:30, because that is what a time field needs. */
export function clock(moment: string): string {
  const date = new Date(moment);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
export const momentAt = (day: string, time: string) => new Date(`${day}T${time}:00`).toISOString();

export function day(iso: string): string {
  const date = localDay(iso);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}

/** "Wednesday, 30 December" in the words and order of the reader's own language. */
export const fullDay = (iso: string) =>
  localDay(iso).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });

// ---- Months, written as YYYY-MM ----

const firstDay = (month: string) => localDay(`${month}-01`);

export const monthName = (month: string) =>
  firstDay(month).toLocaleDateString(undefined, { month: "long", year: "numeric" });

export function moveMonth(month: string, by: number): string {
  const date = firstDay(month);
  return isoDay(new Date(date.getFullYear(), date.getMonth() + by, 1)).slice(0, 7);
}

/** The days of a month in whole weeks, Monday to Sunday, so some belong to the months around it. */
export function monthDays(month: string): string[] {
  const first = firstDay(month);
  const before = (first.getDay() + 6) % 7;
  const length = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const total = Math.ceil((before + length) / 7) * 7;
  // Date understands "day 0" and "day 35", and also days that have 23 or 25 hours.
  return Array.from({ length: total }, (_, i) =>
    isoDay(new Date(first.getFullYear(), first.getMonth(), 1 - before + i)),
  );
}

/** 0 is today, 1 is tomorrow, -1 was yesterday. */
export function daysUntil(iso: string): number {
  return Math.round((localDay(iso).getTime() - localDay(today()).getTime()) / 86_400_000);
}

/** How a due date looks next to a task, and how much it should stand out. */
export function due(task: Pick<Task, "dueDate" | "state">): { text: string; tone: "late" | "soon" | "" } | null {
  if (!task.dueDate) return null;
  if (!isOpen(task)) return { text: day(task.dueDate), tone: "" };
  const days = daysUntil(task.dueDate);
  if (days < 0) return { text: `${-days} ${days === -1 ? "day" : "days"} late`, tone: "late" };
  if (days === 0) return { text: "Due today", tone: "soon" };
  if (days === 1) return { text: "Due tomorrow", tone: "soon" };
  return { text: day(task.dueDate), tone: "" };
}

export function timeLeft(dueDate: string): string {
  const days = daysUntil(dueDate);
  if (days < 0) return `was due ${day(dueDate)}`;
  if (days === 0) return "due today";
  return `${days} ${days === 1 ? "day" : "days"} left`;
}

// ---- Help for working with Git ----

/** Starts with the key, so that Forge can connect the pull request to the task later. */
export function branchName(task: Pick<Task, "key" | "title">): string {
  const words = task.title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .split(/[\s-]+/)
    .filter(Boolean);
  let name = task.key.toLowerCase();
  for (const word of words) {
    if (name.length + word.length + 1 > 50) break;
    name += `-${word}`;
  }
  return name;
}

/** The lines of a list in Markdown: "- One\n* Two" gives ["One", "Two"]. */
export function listItems(markdown: string): string[] {
  return [...markdown.matchAll(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ x]\]\s*)?(.+)$/gim)].map((m) => m[1]!.trim());
}

// ---- Notifications ----

/** One line of the inbox, without the name of the person who did it. */
export function announce(n: Notification): string {
  switch (n.type) {
    case "handoff":
      return "handed you a task";
    case "mention":
      return "mentioned you";
    case "comment":
      return "commented";
    case "review_requested":
      return "asked for a review";
    case "changes_requested":
      return "requested changes";
    case "approved":
      return "approved your work";
    case "ci_failed":
      return "The checks failed on GitHub";
    case "github_review":
      return "There is a new review on GitHub";
    case "unblocked":
      return "Nothing is in the way any more";
    default:
      return n.type.replaceAll("_", " ");
  }
}

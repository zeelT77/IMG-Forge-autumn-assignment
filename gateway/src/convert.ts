// Turns gRPC messages into the JSON that the browser gets.

import type { DescEnum } from "@bufbuild/protobuf";
import { type Timestamp, timestampDate } from "@bufbuild/protobuf/wkt";

import type { PersonalAccessToken } from "../gen/forge/identity/v1/identity_service_pb.js";
import { type Member, MemberKind, MemberStatusSchema } from "../gen/forge/identity/v1/member_pb.js";
import {
  type Activity,
  type Comment,
  CommentVisibilitySchema,
} from "../gen/forge/tracker/v1/activity_pb.js";
import { type AgentRun, AgentRunStateSchema } from "../gen/forge/tracker/v1/agent_pb.js";
import {
  CheckStateSchema,
  type PullRequest,
  PullRequestStateSchema,
} from "../gen/forge/tracker/v1/github_pb.js";
import type { Notification, Progress, Week } from "../gen/forge/tracker/v1/progress_pb.js";
import {
  type Label,
  type Milestone,
  type Person,
  type Project,
  ProjectRoleSchema,
  ProjectStatusSchema,
} from "../gen/forge/tracker/v1/project_pb.js";
import type { Reminder } from "../gen/forge/tracker/v1/reminder_pb.js";
import {
  type ChecklistItem,
  type Task,
  TaskPrioritySchema,
  TaskStateSchema,
  TaskTypeSchema,
} from "../gen/forge/tracker/v1/task_pb.js";
import type { GetTeamProgressResponse, ProjectMember } from "../gen/forge/tracker/v1/tracker_service_pb.js";

/** Connects an enum in the contract to short words: TASK_STATE_IN_REVIEW is "in_review". */
function words(schema: DescEnum, prefix: string) {
  const short = (name: string) => name.slice(prefix.length).toLowerCase();
  return {
    toWord: (value: number) => {
      const found = schema.values.find((v) => v.number === value);
      return found ? short(found.name) : "unknown";
    },
    /** Words are checked by the route's schema first, so an unknown one is a bug. */
    toEnum: (word: string | undefined) => {
      if (word === undefined) return undefined;
      const found = schema.values.find((v) => v.number !== 0 && short(v.name) === word);
      if (!found) throw new Error(`${word} is not in ${schema.name}`);
      return found.number;
    },
    all: schema.values.filter((v) => v.number !== 0).map((v) => short(v.name)),
  };
}

export const states = words(TaskStateSchema, "TASK_STATE_");
export const priorities = words(TaskPrioritySchema, "TASK_PRIORITY_");
export const types = words(TaskTypeSchema, "TASK_TYPE_");
export const roles = words(ProjectRoleSchema, "PROJECT_ROLE_");
export const visibilities = words(CommentVisibilitySchema, "COMMENT_VISIBILITY_");
export const memberStatuses = words(MemberStatusSchema, "MEMBER_STATUS_");
export const projectStatuses = words(ProjectStatusSchema, "PROJECT_STATUS_");

const pullRequestStates = words(PullRequestStateSchema, "PULL_REQUEST_STATE_");
const runStates = words(AgentRunStateSchema, "AGENT_RUN_STATE_");
const checkStates = words(CheckStateSchema, "CHECK_STATE_");

const time = (t: Timestamp | undefined) => (t ? timestampDate(t).toISOString() : null);

export function person(p: Person | undefined) {
  return p ? { id: p.memberId, name: p.name, avatarUrl: p.avatarUrl ?? null, hasLeft: p.hasLeft } : null;
}

export function member(m: Member | undefined) {
  if (!m) throw new Error("Identity sent no member");
  return {
    id: m.memberId,
    name: m.displayName,
    avatarUrl: m.avatarUrl ?? null,
    isAdmin: m.platformRoles.includes("admin"),
    isBot: m.kind === MemberKind.BOT,
    status: memberStatuses.toWord(m.status),
    bio: m.bio,
    githubUsername: m.githubUsername || null,
  };
}

export function agentRun(r: AgentRun) {
  return {
    id: r.runId,
    agent: r.agent,
    taskKey: r.taskKey || null,
    state: runStates.toWord(r.state),
    summary: r.summary,
    model: r.model,
    correlationId: r.correlationId,
    startedAt: time(r.startedAt),
    finishedAt: time(r.finishedAt),
    steps: r.steps.map((s) => ({
      name: s.name,
      input: s.input,
      output: s.output,
      failed: s.failed,
      milliseconds: s.milliseconds,
    })),
  };
}

export function project(p: Project | undefined) {
  if (!p) throw new Error("Tracker sent no project");
  return {
    key: p.key,
    name: p.name,
    description: p.description,
    githubRepo: p.githubRepo ?? null,
    lead: person(p.lead),
    status: projectStatuses.toWord(p.status),
  };
}

export function projectMember(m: ProjectMember) {
  return { ...person(m.person), roles: m.roles.map(roles.toWord) };
}

export function label(l: Label | undefined) {
  if (!l) throw new Error("Tracker sent no label");
  return { id: l.labelId, name: l.name, color: l.color };
}

export function milestone(m: Milestone | undefined) {
  if (!m) throw new Error("Tracker sent no milestone");
  return {
    id: m.milestoneId,
    name: m.name,
    dueDate: m.dueDate || null,
    tasksDone: m.tasksDone,
    tasksTotal: m.tasksTotal,
  };
}

export function checklistItem(i: ChecklistItem | undefined) {
  if (!i) throw new Error("Tracker sent no checklist item");
  return { id: i.itemId, text: i.text, done: i.done };
}

function pullRequest(p: PullRequest) {
  return {
    number: p.number,
    title: p.title,
    url: p.url,
    branch: p.branch,
    author: p.author,
    state: pullRequestStates.toWord(p.state),
    checks: p.checks.map((c) => ({ name: c.name, state: checkStates.toWord(c.state), url: c.url })),
  };
}

export function task(t: Task | undefined) {
  if (!t) throw new Error("Tracker sent no task");
  return {
    key: t.key,
    title: t.title,
    description: t.description,
    acceptanceCriteria: t.acceptanceCriteria,
    state: states.toWord(t.state),
    priority: priorities.toWord(t.priority),
    type: types.toWord(t.type),
    createdBy: person(t.createdBy),
    assignee: person(t.assignee),
    reviewer: person(t.reviewer),
    dueDate: t.dueDate || null,
    estimate: t.estimate || null,
    labels: t.labels.map(label),
    milestone: t.milestone ? { id: t.milestone.milestoneId, name: t.milestone.name } : null,
    checklistDone: t.checklistDone,
    checklistTotal: t.checklistTotal,
    openBlockers: t.openBlockers,
    pullRequests: t.pullRequests.map(pullRequest),
    version: t.version,
    createdAt: time(t.createdAt),
    updatedAt: time(t.updatedAt),
  };
}

export function comment(c: Comment | undefined) {
  if (!c) throw new Error("Tracker sent no comment");
  return {
    id: c.commentId,
    author: person(c.author),
    body: c.body,
    visibility: visibilities.toWord(c.visibility),
    mentions: c.mentions.map(person),
    createdAt: time(c.createdAt),
  };
}

export function activity(a: Activity) {
  return {
    id: a.activityId,
    type: a.type,
    actor: person(a.actor),
    data: a.data,
    from: person(a.fromPerson),
    to: person(a.toPerson),
    linkUrl: a.linkUrl ?? null,
    createdAt: time(a.createdAt),
  };
}

export function accessToken(t: PersonalAccessToken | undefined) {
  if (!t) throw new Error("Identity sent no token");
  return {
    id: t.tokenId,
    name: t.name,
    scopes: t.scopes,
    createdAt: time(t.createdAt),
    expiresAt: time(t.expiresAt),
    lastUsedAt: time(t.lastUsedAt),
  };
}

export function notification(n: Notification) {
  return {
    id: n.notificationId,
    type: n.type,
    actor: person(n.actor),
    taskKey: n.taskKey,
    taskTitle: n.taskTitle,
    text: n.text,
    points: n.points,
    read: n.read,
    createdAt: time(n.createdAt),
  };
}

export function reminder(r: Reminder | undefined) {
  if (!r) throw new Error("Tracker sent no reminder");
  return { id: r.reminderId, text: r.text, remindAt: time(r.remindAt) };
}

const week = ({ startsOn, points, tasks }: Week) => ({ startsOn, points, tasks });

export function progress(p: Progress | undefined) {
  if (!p) throw new Error("Tracker sent no progress");
  const { points, level, levelName, levelFrom, levelTo, streakWeeks, bestStreakWeeks, tasksFinished, tasksReviewed } = p;
  return {
    points,
    level,
    levelName,
    levelFrom,
    levelTo,
    streakWeeks,
    bestStreakWeeks,
    tasksFinished,
    tasksReviewed,
    weeks: p.weeks.map(week),
    badges: p.badges.map((b) => ({
      code: b.code,
      name: b.name,
      description: b.description,
      progress: b.progress,
      goal: b.goal,
    })),
    recent: p.recent.map((r) => ({
      taskKey: r.taskKey,
      taskTitle: r.taskTitle,
      points: r.points,
      firstTry: r.firstTry,
      onTime: r.onTime,
      finishedAt: time(r.finishedAt),
    })),
  };
}

export function teamProgress(t: GetTeamProgressResponse) {
  return {
    goal: t.goal,
    weeks: t.weeks.map(week),
    finished: t.finished.map(task),
    kudos: t.kudos.map((k) => ({ from: person(k.from), to: person(k.to), taskKey: k.taskKey, text: k.text })),
  };
}

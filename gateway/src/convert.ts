// Turns gRPC messages into the JSON that the browser gets.

import type { DescEnum } from "@bufbuild/protobuf";
import { type Timestamp, timestampDate } from "@bufbuild/protobuf/wkt";

import type { PersonalAccessToken } from "../gen/forge/identity/v1/identity_service_pb.js";
import {
  type Activity,
  type Comment,
  CommentVisibilitySchema,
} from "../gen/forge/tracker/v1/activity_pb.js";
import {
  type Person,
  type Project,
  ProjectRoleSchema,
  ProjectStatusSchema,
} from "../gen/forge/tracker/v1/project_pb.js";
import {
  type Task,
  TaskPrioritySchema,
  TaskStateSchema,
  TaskTypeSchema,
} from "../gen/forge/tracker/v1/task_pb.js";
import type { ProjectMember } from "../gen/forge/tracker/v1/tracker_service_pb.js";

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
const projectStatuses = words(ProjectStatusSchema, "PROJECT_STATUS_");

const time = (t: Timestamp | undefined) => (t ? timestampDate(t).toISOString() : null);

export function person(p: Person | undefined) {
  return p ? { id: p.memberId, name: p.name, avatarUrl: p.avatarUrl ?? null } : null;
}

export function project(p: Project) {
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

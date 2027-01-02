// Everything the frontend knows about the gateway.

export type State = "backlog" | "todo" | "in_progress" | "in_review" | "blocked" | "done" | "cancelled";
export type Priority = "low" | "medium" | "high" | "urgent";
export type TaskType = "feature" | "bug" | "chore" | "docs";
export type Role = "mentor" | "developer";

export interface Me {
  id: string;
  /** Missing while Identity is down. */
  name: string | null;
  avatarUrl: string | null;
  isAdmin: boolean;
  bio: string;
  githubUsername: string | null;
}

export interface Person {
  id: string;
  name: string;
  avatarUrl?: string | null;
  /** Graduated, deactivated, or not in the project any more. */
  hasLeft?: boolean;
}

export type MemberStatus = "active" | "deactivated" | "graduated";

/** Someone in Forge, whether or not they are in one of your projects. */
export interface Member extends Person {
  isAdmin: boolean;
  /** Our AI agents. They can comment, and nothing more. */
  isBot: boolean;
  status: MemberStatus;
}

/** One piece of work of an AI agent, with everything it did. */
export interface AgentRun {
  id: string;
  agent: string;
  taskKey: string | null;
  state: "running" | "done" | "skipped" | "failed";
  summary: string;
  model: string;
  correlationId: string;
  startedAt: string;
  finishedAt: string | null;
  steps: { name: string; input: string; output: string; failed: boolean; milliseconds: number }[];
}

/** What the card about a person shows. */
export interface PersonDetails {
  person: Person & { isAdmin: boolean; bio: string; githubUsername: string | null };
  /** Only projects that you may see too. */
  projects: { key: string; name: string; roles: Role[] }[];
}

export interface ProjectMember extends Person {
  roles: Role[];
}

export interface Project {
  key: string;
  name: string;
  description: string;
  githubRepo: string | null;
  lead: Person | null;
  status: "active" | "archived";
}

export interface Label {
  id: string;
  name: string;
  color: string;
}

export interface Milestone {
  id: string;
  name: string;
  /** YYYY-MM-DD, like every day without a time. */
  dueDate: string | null;
  tasksDone: number;
  tasksTotal: number;
}

export interface ProjectDetails {
  project: Project;
  labels: Label[];
  milestones: Milestone[];
}

export type CheckState = "running" | "passed" | "failed" | "cancelled";

export interface PullRequest {
  number: number;
  title: string;
  url: string;
  branch: string;
  /** A GitHub name. */
  author: string;
  state: "draft" | "open" | "merged" | "closed";
  /** The results for its newest commit. */
  checks: { name: string; state: CheckState; url: string }[];
}

export interface Task {
  key: string;
  title: string;
  description: string;
  acceptanceCriteria: string;
  state: State;
  priority: Priority;
  type: TaskType;
  createdBy: Person | null;
  assignee: Person | null;
  reviewer: Person | null;
  dueDate: string | null;
  estimate: number | null;
  labels: Label[];
  milestone: { id: string; name: string } | null;
  checklistDone: number;
  checklistTotal: number;
  openBlockers: number;
  /** The newest one first. */
  pullRequests: PullRequest[];
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface Comment {
  id: string;
  author: Person | null;
  body: string;
  visibility: "public" | "internal";
  createdAt: string;
}

export interface Activity {
  id: string;
  type: string;
  actor: Person | null;
  data: Record<string, string>;
  from: Person | null;
  to: Person | null;
  linkUrl: string | null;
  createdAt: string;
}

export interface ChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export interface TaskDetails {
  task: Task;
  comments: Comment[];
  timeline: Activity[];
  checklist: ChecklistItem[];
  blockedBy: Task[];
  blocks: Task[];
}

export interface MyTasks {
  tasks: Task[];
  toReview: Task[];
}

export interface Notification {
  id: string;
  type: string;
  actor: Person | null;
  taskKey: string;
  taskTitle: string;
  text: string;
  read: boolean;
  createdAt: string;
}

/** A note to yourself. Nobody else can see it. */
export interface Reminder {
  id: string;
  text: string;
  remindAt: string;
}

export interface Week {
  startsOn: string;
  tasks: number;
}

export interface TeamProgress {
  weeks: Week[];
  finished: Task[];
}

export interface AccessToken {
  id: string;
  name: string;
  scopes: string[];
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
}

export interface TaskChanges {
  title?: string;
  description?: string;
  acceptanceCriteria?: string;
  state?: State;
  priority?: Priority;
  type?: TaskType;
  /** In these four, an empty text or 0 removes the value. */
  dueDate?: string;
  estimate?: number;
  milestoneId?: string;
  reviewerId?: string;
  labelIds?: string[];
}

export interface NewTask {
  title: string;
  acceptanceCriteria: string;
  description: string;
  priority: Priority;
  type: TaskType;
  dueDate: string;
  estimate: number;
  milestoneId: string;
  labelIds: string[];
}

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "offline", "Can't reach Forge. Check your connection and try again.");
  }
  if (response.status === 204) return undefined as T;
  const json = await response.json().catch(() => null);
  if (response.ok && json) return json;
  throw new ApiError(
    response.status,
    json?.error?.code ?? "unavailable",
    json?.error?.message ?? "Forge isn't answering. Check that the gateway is running.",
  );
}

const part = encodeURIComponent;

export const api = {
  // ---- You ----
  login: (email: string, password: string) => send<{ member: Me }>("POST", "/login", { email, password }),
  logout: () => send<void>("POST", "/logout"),
  me: () => send<{ member: Me }>("GET", "/me").then((r) => r.member),
  updateMe: (changes: { name?: string; avatarUrl?: string; bio?: string; githubUsername?: string }) =>
    send<{ member: Me }>("PATCH", "/me", changes).then((r) => r.member),
  changePassword: (currentPassword: string, newPassword: string) =>
    send<void>("POST", "/me/password", { currentPassword, newPassword }),
  notifications: () => send<{ notifications: Notification[]; unread: number }>("GET", "/notifications"),
  markRead: (ids: string[]) => send<void>("POST", "/notifications/read", { ids }),
  markAllRead: () => send<void>("POST", "/notifications/read", { all: true }),
  reminders: () => send<{ reminders: Reminder[] }>("GET", "/reminders").then((r) => r.reminders),
  createReminder: (text: string, remindAt: string) =>
    send<{ reminder: Reminder }>("POST", "/reminders", { text, remindAt }),
  updateReminder: (id: string, changes: { text?: string; remindAt?: string; done?: boolean }) =>
    send<{ reminder: Reminder }>("PATCH", `/reminders/${part(id)}`, changes),
  deleteReminder: (id: string) => send<void>("DELETE", `/reminders/${part(id)}`),
  tokens: () => send<{ tokens: AccessToken[] }>("GET", "/tokens").then((r) => r.tokens),
  createToken: (token: { name: string; scopes: string[]; expiresInDays: number }) =>
    send<{ secret: string; token: AccessToken }>("POST", "/tokens", token),
  revokeToken: (id: string) => send<void>("DELETE", `/tokens/${part(id)}`),

  // ---- Everyone ----
  directory: () => send<{ members: Member[] }>("GET", "/members").then((r) => r.members),
  person: (id: string) => send<PersonDetails>("GET", `/members/${part(id)}`),
  setStatus: (id: string, status: MemberStatus) => send<{ member: Member }>("PATCH", `/members/${part(id)}`, { status }),

  // ---- Projects ----
  projects: () => send<{ projects: Project[] }>("GET", "/projects").then((r) => r.projects),
  project: (key: string) => send<ProjectDetails>("GET", `/projects/${part(key)}`),
  createProject: (project: { key: string; name: string; description: string; githubRepo: string; leadId: string }) =>
    send<{ project: Project }>("POST", "/projects", project).then((r) => r.project),
  updateProject: (
    key: string,
    changes: Partial<Pick<Project, "name" | "description" | "status"> & { githubRepo: string; leadId: string }>,
  ) => send<{ project: Project }>("PATCH", `/projects/${part(key)}`, changes),
  agentRuns: async (key: string) => (await send<{ runs: AgentRun[] }>("GET", `/projects/${part(key)}/agents`)).runs,
  team: (key: string) => send<TeamProgress>("GET", `/projects/${part(key)}/team`),
  members: (project: string) =>
    send<{ members: ProjectMember[] }>("GET", `/projects/${part(project)}/members`).then((r) => r.members),
  addMember: (project: string, memberId: string, role: Role) =>
    send<{ member: Person }>("POST", `/projects/${part(project)}/members`, { memberId, role }),
  removeMember: (project: string, memberId: string, role: Role) =>
    send<void>("DELETE", `/projects/${part(project)}/members/${part(memberId)}?role=${role}`),
  createLabel: (project: string, name: string, color: string) =>
    send<{ label: Label }>("POST", `/projects/${part(project)}/labels`, { name, color }),
  deleteLabel: (project: string, id: string) => send<void>("DELETE", `/projects/${part(project)}/labels/${part(id)}`),
  createMilestone: (project: string, name: string, dueDate: string) =>
    send<{ milestone: Milestone }>("POST", `/projects/${part(project)}/milestones`, { name, dueDate }),
  updateMilestone: (project: string, id: string, name: string, dueDate: string) =>
    send<{ milestone: Milestone }>("PUT", `/projects/${part(project)}/milestones/${part(id)}`, { name, dueDate }),
  deleteMilestone: (project: string, id: string) =>
    send<void>("DELETE", `/projects/${part(project)}/milestones/${part(id)}`),

  // ---- Tasks ----
  /** Every task of a project. The gateway sends them in pages. */
  async tasks(project: string): Promise<Task[]> {
    const all: Task[] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const query: string = cursor && `?cursor=${part(cursor)}`;
      const page = await send<{ tasks: Task[]; nextCursor: string | null }>(
        "GET",
        `/projects/${part(project)}/tasks${query}`,
      );
      all.push(...page.tasks);
      cursor = page.nextCursor;
    }
    return all;
  },
  myTasks: () => send<MyTasks>("GET", "/my-tasks"),
  search: (text: string) => send<{ tasks: Task[] }>("GET", `/search?q=${part(text)}`).then((r) => r.tasks),
  task: (key: string) => send<TaskDetails>("GET", `/tasks/${part(key)}`),
  createTask: (project: string, task: NewTask) =>
    send<{ task: Task }>("POST", `/projects/${part(project)}/tasks`, task).then((r) => r.task),

  // These send the version we are looking at, so we never overwrite someone's newer work.
  updateTask: (task: Task, changes: TaskChanges) =>
    send<{ task: Task }>("PATCH", `/tasks/${task.key}`, { expectedVersion: task.version, ...changes }).then((r) => r.task),
  submit: (task: Task) => act(task, "submit"),
  approve: (task: Task, note = "") => act(task, "approve", { note }),
  requestChanges: (task: Task, note: string) => act(task, "request-changes", { note }),
  handoff: (task: Task, assigneeId: string, note: string) => act(task, "handoff", { assigneeId, note }),

  comment: (task: Task, body: string, visibility: Comment["visibility"], mentionedMemberIds: string[]) =>
    send<{ comment: Comment }>("POST", `/tasks/${task.key}/comments`, { body, visibility, mentionedMemberIds }),
  addItem: (task: Task, text: string) => send<unknown>("POST", `/tasks/${task.key}/checklist`, { text }),
  updateItem: (task: Task, id: string, changes: { text?: string; done?: boolean }) =>
    send<unknown>("PATCH", `/tasks/${task.key}/checklist/${part(id)}`, changes),
  removeItem: (task: Task, id: string) => send<void>("DELETE", `/tasks/${task.key}/checklist/${part(id)}`),
  addBlocker: (task: Task, blockedBy: string) => send<void>("POST", `/tasks/${task.key}/blockers`, { blockedBy }),
  removeBlocker: (task: Task, blockedBy: string) => send<void>("DELETE", `/tasks/${task.key}/blockers/${part(blockedBy)}`),
};

const act = (task: Task, action: string, more: object = {}) =>
  send<{ task: Task }>("POST", `/tasks/${task.key}/${action}`, { expectedVersion: task.version, ...more }).then(
    (r) => r.task,
  );

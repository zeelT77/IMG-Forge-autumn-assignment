// Loading and changing data. React Query keeps the answers, shares them between
// screens and loads them again when they may be old.

import { MutationCache, QueryCache, QueryClient, type QueryKey, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";

import { api, ApiError, type Me, type Reminder, type Member } from "./api.ts";
import { toast } from "./components/Toasts.tsx";

export function makeQueryClient(): QueryClient {
  // When the login has expired, any request can be the first to find out.
  const onError = (error: Error) => {
    if (error instanceof ApiError && error.status === 401) client.setQueryData(["me"], null);
  };
  const client = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      queries: {
        staleTime: 5_000,
        // Trying again helps when a service is starting, not when we did something wrong.
        retry: (count, error) => count < 2 && error instanceof ApiError && error.status >= 500,
      },
    },
  });
  return client;
}

/** Between two people on one computer: the second must not see the first one's data. */
export function forgetEverything(client: QueryClient): void {
  client.removeQueries({ predicate: (query) => query.queryKey[0] !== "me" });
}

export function useMe() {
  return useQuery<Me | null>({
    queryKey: ["me"],
    queryFn: () =>
      api.me().catch((error) => {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }),
    staleTime: 60_000,
  });
}

export const useProjects = () => useQuery({ queryKey: ["projects"], queryFn: api.projects });

export const useMembers = (project: string) =>
  useQuery({ queryKey: ["members", project], queryFn: () => api.members(project), staleTime: 60_000, enabled: project !== "" });

const projectQuery = (project: string) => ({
  queryKey: ["project", project],
  queryFn: () => api.project(project),
  staleTime: 30_000,
});
const tasksQuery = (project: string) => ({ queryKey: ["tasks", project], queryFn: () => api.tasks(project) });

export const useProject = (project: string) => useQuery(projectQuery(project));

export const useTeam = (project: string) =>
  useQuery({ queryKey: ["team", project], queryFn: () => api.team(project), refetchInterval: 30_000 });

export const usePerson = (id: string) =>
  useQuery({ queryKey: ["person", id], queryFn: () => api.person(id), staleTime: 60_000 });

export const useAgentRuns = (project: string) =>
  useQuery({ queryKey: ["agents", project], queryFn: () => api.agentRuns(project), refetchInterval: 5_000 });

/** Everyone in Forge, and our AI agents. */
export const useEveryone = () => useQuery({ queryKey: ["directory"], queryFn: api.directory });

const peopleOnly = (members: Member[]) => members.filter((m) => !m.isBot);
export const useDirectory = () => useQuery({ queryKey: ["directory"], queryFn: api.directory, select: peopleOnly });

// Other people work too, so open screens look for changes every few seconds.
export const useTasks = (project: string) =>
  useQuery({ ...tasksQuery(project), refetchInterval: 10_000 });

/** The tasks and milestones of several projects together. What has not arrived yet is simply missing. */
export function useCalendar(projects: string[]) {
  const tasks = useQueries({ queries: projects.map((p) => ({ ...tasksQuery(p), refetchInterval: 30_000 })) });
  const details = useQueries({ queries: projects.map(projectQuery) });
  const all = [...tasks, ...details];
  return {
    tasks: tasks.flatMap((q) => q.data ?? []),
    milestones: details.flatMap((q, i) => (q.data?.milestones ?? []).map((m) => ({ ...m, project: projects[i]! }))),
    loading: all.some((q) => q.isPending),
    error: all.find((q) => q.error && !q.data)?.error,
  };
}

export const useMyTasks = () => useQuery({ queryKey: ["my-tasks"], queryFn: api.myTasks, refetchInterval: 15_000 });

export const useTask = (key: string | undefined) =>
  useQuery({ queryKey: ["task", key], queryFn: () => api.task(key!), enabled: !!key, refetchInterval: 10_000 });

export const useNotifications = () =>
  useQuery({ queryKey: ["notifications"], queryFn: api.notifications, refetchInterval: 15_000 });

export const useReminders = () =>
  useQuery({ queryKey: ["reminders"], queryFn: api.reminders, refetchInterval: 60_000 });

export const projectOf = (taskKey: string) => taskKey.slice(0, taskKey.lastIndexOf("-")).toUpperCase();

interface Action<T> {
  run: () => Promise<T>;
  /** What to load again afterwards. */
  refresh: QueryKey[];
  /** A short message for when it worked. */
  done?: string;
  /** Puts things back. Shown as a button next to the message. */
  undo?: (result: T) => void;
}

/** Runs any change. If it is refused, explains why and loads the truth again. */
export function useAction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ run }: Action<any>) => run(),
    onSuccess: (result, { done, undo }) => {
      if (done) toast(done, "done", undo && (() => undo(result)));
    },
    onError: (error) => toast(error.message, "problem"),
    onSettled: (_result, _error, { refresh }) =>
      Promise.all(refresh.map((queryKey) => client.invalidateQueries({ queryKey }))),
  });
}

/** Everything on the screen that a change to a task may touch. */
export const taskKeys = (taskKey: string): QueryKey[] => [
  ["task"], // also the tasks that wait for this one
  ["tasks", projectOf(taskKey)],
  ["project", projectOf(taskKey)],
  ["team", projectOf(taskKey)],
  ["my-tasks"],
];

/** Ticks a reminder off. It leaves the screen at once, and "Undo" brings it back. */
export function useReminderDone() {
  const client = useQueryClient();
  const action = useAction();
  const set = (reminder: Reminder, done: boolean) => () => api.updateReminder(reminder.id, { done });
  const refresh = [["reminders"]];
  return (reminder: Reminder) => {
    client.setQueryData<Reminder[]>(["reminders"], (all) => all?.filter((r) => r.id !== reminder.id));
    action.mutate({
      run: set(reminder, true),
      refresh,
      done: "Reminder done",
      undo: () => action.mutate({ run: set(reminder, false), refresh }),
    });
  };
}

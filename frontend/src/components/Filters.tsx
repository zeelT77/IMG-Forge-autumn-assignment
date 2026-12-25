import { useSearchParams } from "react-router";

import type { Me, ProjectMember, Task } from "../api.ts";
import { useProject } from "../data.ts";
import { daysUntil, isOpen, keysOf, PRIORITIES, STATES, TYPES } from "../rules.ts";
import { useShortcuts } from "../shortcuts.ts";

const NAMES = ["state", "priority", "type", "assignee", "label", "milestone", "due"] as const;
type Name = (typeof NAMES)[number];

const DUE = { late: "Late", week: "In the next 7 days", none: "No due date" };

function isDue(task: Task, wanted: string): boolean {
  if (!task.dueDate) return wanted === "none";
  const days = daysUntil(task.dueDate);
  return isOpen(task) && (wanted === "late" ? days < 0 : wanted === "week" && days >= 0 && days <= 7);
}

/** Does the task fit all the filters that are set? */
export function matches(task: Task, get: (name: Name) => string): boolean {
  const fits = (name: Name, value: string) => !get(name) || get(name) === value;
  return (
    fits("state", task.state) &&
    fits("priority", task.priority) &&
    fits("type", task.type) &&
    fits("assignee", task.assignee?.id ?? "nobody") &&
    fits("milestone", task.milestone?.id ?? "none") &&
    (!get("label") || task.labels.some((l) => l.id === get("label"))) &&
    (!get("due") || isDue(task, get("due")))
  );
}

/** The filters live in the address, so a filtered board can be shared as a link. */
export function useFilters(me: Me) {
  const [params, setParams] = useSearchParams();
  const get = (name: Name) => params.get(name) ?? "";
  const set = (name: Name, value: string) =>
    setParams(
      (old) => {
        if (value) old.set(name, value);
        else old.delete(name);
        return old;
      },
      { replace: true },
    );
  const onlyMine = get("assignee") === me.id;
  const toggleMine = () => set("assignee", onlyMine ? "" : me.id);
  useShortcuts({ m: toggleMine });
  return {
    get,
    set,
    onlyMine,
    toggleMine,
    matches: (task: Task) => matches(task, get),
    active: NAMES.some(get),
    clear: () => setParams({}, { replace: true }),
  };
}

export function Filters(props: {
  project: string;
  filters: ReturnType<typeof useFilters>;
  members?: ProjectMember[];
  withState?: boolean;
}) {
  const { project, filters, members = [], withState } = props;
  const details = useProject(project).data;
  const select = (name: Name, label: string, options: [string, string][]) => (
    <select
      aria-label={label}
      className={filters.get(name) ? "filter on" : "filter"}
      value={filters.get(name)}
      onChange={(event) => filters.set(name, event.target.value)}
    >
      <option value="">{label}</option>
      {options.map(([value, text]) => (
        <option key={value} value={value}>
          {text}
        </option>
      ))}
    </select>
  );
  const all = <K extends string>(names: Record<K, string>) => keysOf(names).map((k): [string, string] => [k, names[k]]);
  return (
    <div className="filters">
      <button
        type="button"
        className={filters.onlyMine ? "filter on" : "filter"}
        aria-pressed={filters.onlyMine}
        title="Press M"
        onClick={filters.toggleMine}
      >
        My tasks
      </button>
      {withState && select("state", "State", all(STATES))}
      {select("priority", "Priority", all(PRIORITIES))}
      {select("assignee", "Assignee", [
        ...members.filter((m) => m.roles.includes("developer")).map((m): [string, string] => [m.id, m.name]),
        ["nobody", "Nobody"],
      ])}
      {select("type", "Type", all(TYPES))}
      {!!details?.labels.length &&
        select(
          "label",
          "Label",
          details.labels.map((l) => [l.id, l.name]),
        )}
      {!!details?.milestones.length &&
        select("milestone", "Milestone", [
          ...details.milestones.map((m): [string, string] => [m.id, m.name]),
          ["none", "No milestone"],
        ])}
      {select("due", "Due", all(DUE))}
      {filters.active && (
        <button type="button" className="link" onClick={filters.clear}>
          Clear
        </button>
      )}
    </div>
  );
}

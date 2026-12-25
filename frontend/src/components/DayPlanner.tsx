// The calendar on Today: due dates, milestones and your reminders, day by day.

import { type KeyboardEvent, type ReactElement, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";

import type { Me, Project, Reminder, Task } from "../api.ts";
import { useCalendar, useReminders } from "../data.ts";
import {
  addDays,
  clock,
  day as shortDay,
  dayOf,
  fullDay,
  isDay,
  isLate,
  isOpen,
  keysOf,
  monthDays,
  monthName,
  moveMonth,
  PRIORITIES,
  today,
} from "../rules.ts";
import { useShortcuts } from "../shortcuts.ts";
import { MilestoneEntry, ReminderEntry, TaskEntry } from "./entries.tsx";
import { Icon } from "./icons.tsx";
import { ReminderDialog } from "./ReminderDialog.tsx";

const STEPS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

const order = keysOf(PRIORITIES);
/** Open tasks first, the urgent ones on top. */
const byImportance = (a: Task, b: Task) =>
  Number(isOpen(b)) - Number(isOpen(a)) || order.indexOf(a.priority) - order.indexOf(b.priority);

export function DayPlanner({ me, projects }: { me: Me; projects: Project[] }) {
  // The day and the filters are copied to the address. So after opening a task,
  // Back brings you to the same place. They are not read from there all the time,
  // because the address changes a moment too late for quick arrow keys.
  const [params, setParams] = useSearchParams();
  const [chosen, setChosen] = useState(() => (isDay(params.get("day") ?? "") ? params.get("day")! : today()));
  const [wanted, setWanted] = useState(params.get("project") ?? "");
  const [mine, setMine] = useState(params.get("mine") === "1");
  const project = projects.some((p) => p.key === wanted) ? wanted : "";
  const [month, setMonth] = useState(chosen.slice(0, 7));
  const [direction, setDirection] = useState<"later" | "earlier">("later");
  const [dialog, setDialog] = useState<{ reminder?: Reminder } | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const moved = useRef(false); // with the arrow keys, so the focus has to follow

  const calendar = useCalendar(project ? [project] : projects.map((p) => p.key));
  const reminders = useReminders().data ?? [];
  const milestones = calendar.milestones.filter((m) => m.dueDate);
  const tasks = calendar.tasks
    .filter((t) => t.dueDate && t.state !== "cancelled" && (!mine || t.assignee?.id === me.id))
    .sort(byImportance);

  useEffect(() => {
    if (moved.current) grid.current?.querySelector<HTMLElement>("[aria-pressed=true]")?.focus();
    moved.current = false;
  }, [chosen]);

  useEffect(() => {
    const address: Record<string, string> = {};
    if (chosen !== today()) address.day = chosen;
    if (wanted) address.project = wanted;
    if (mine) address.mine = "1";
    setParams(address, { replace: true });
  }, [chosen, wanted, mine]);

  function show(next: string) {
    setDirection(next < month ? "earlier" : "later");
    setMonth(next);
  }
  function choose(day: string) {
    setChosen(day);
    if (day.slice(0, 7) !== month) show(day.slice(0, 7));
  }
  function onKeyDown(event: KeyboardEvent) {
    const step = STEPS[event.key];
    if (!step) return;
    event.preventDefault();
    moved.current = true;
    choose(addDays(chosen, step));
  }
  const toggleMine = () => setMine(!mine);
  useShortcuts({ m: toggleMine });

  const on = (day: string) => ({
    reminders: reminders.filter((r) => dayOf(r.remindAt) === day),
    milestones: milestones.filter((m) => m.dueDate === day),
    tasks: tasks.filter((t) => t.dueDate === day),
  });
  const openReminder = (reminder: Reminder) => setDialog({ reminder });
  const isToday = chosen === today();
  const plan = on(chosen);
  const entries = [
    // Forgotten ones from earlier days belong to today.
    ...(isToday ? reminders.filter((r) => dayOf(r.remindAt) < chosen) : []),
    ...plan.reminders,
  ].map((r) => <ReminderEntry key={r.id} reminder={r} onOpen={openReminder} />);
  entries.push(
    ...plan.milestones.map((m) => <MilestoneEntry key={m.id} milestone={m} />),
    ...plan.tasks.map((t) => <TaskEntry key={t.key} task={t} />),
  );

  // What comes after the chosen day, whatever kind it is, the nearest first.
  const coming = [
    ...reminders.map((r) => ({
      at: `${dayOf(r.remindAt)} ${clock(r.remindAt)}`,
      entry: <ReminderEntry key={r.id} reminder={r} onOpen={openReminder} />,
    })),
    ...milestones.map((m) => ({ at: m.dueDate!, entry: <MilestoneEntry key={m.id} milestone={m} showDay /> })),
    ...tasks.filter(isOpen).map((t) => ({ at: t.dueDate!, entry: <TaskEntry key={t.key} task={t} showDay /> })),
  ]
    .filter(({ at }) => at.slice(0, 10) > chosen)
    .sort((a, b) => a.at.localeCompare(b.at))
    .map(({ entry }) => entry);

  // Tab must be able to reach one day, also in a month without the chosen one.
  const days = monthDays(month);
  const reachable = days.includes(chosen) ? chosen : `${month}-01`;

  return (
    <section className="planner" aria-label="Calendar and reminders">
      <header>
        <h2 aria-live="polite">{monthName(month)}</h2>
        <button type="button" className="round" aria-label="Month before" onClick={() => show(moveMonth(month, -1))}>
          <Icon name="left" />
        </button>
        <button type="button" className="chip" onClick={() => choose(today())}>
          Today
        </button>
        <button type="button" className="round" aria-label="Next month" onClick={() => show(moveMonth(month, 1))}>
          <Icon name="right" />
        </button>
      </header>
      <div className="planner-filters">
        <button
          type="button"
          className={mine ? "filter on" : "filter"}
          aria-pressed={mine}
          title="Press M"
          onClick={toggleMine}
        >
          My tasks
        </button>
        {projects.length > 1 && (
          <select
            aria-label="Project"
            className={project ? "filter on" : "filter"}
            value={project}
            onChange={(event) => setWanted(event.target.value)}
          >
            <option value="">All projects</option>
            {projects.map((p) => (
              <option key={p.key} value={p.key}>
                {p.name}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="weekdays" aria-hidden="true">
        {["M", "T", "W", "T", "F", "S", "S"].map((letter, i) => (
          <span key={i}>{letter}</span>
        ))}
      </div>
      <div key={month} ref={grid} className={`month ${direction}`} onKeyDown={onKeyDown}>
        {days.map((day) => {
          const has = on(day);
          const open = has.tasks.filter(isOpen);
          const counts = [
            has.reminders.length && `reminders: ${has.reminders.length}`,
            has.milestones.length && `milestones: ${has.milestones.length}`,
            has.tasks.length && `tasks due: ${has.tasks.length}`,
            open.some(isLate) && "late",
          ].filter(Boolean);
          const names = [!day.startsWith(month) && "outside", day === today() && "now"].filter(Boolean).join(" ");
          return (
            <button
              key={day}
              type="button"
              className={names || undefined}
              aria-pressed={day === chosen}
              aria-label={[fullDay(day), ...counts].join(", ")}
              title={[...has.reminders.map((r) => r.text), ...has.milestones.map((m) => m.name), ...has.tasks.map((t) => t.title)].join("\n")}
              tabIndex={day === reachable ? 0 : -1}
              onClick={() => choose(day)}
            >
              {Number(day.slice(8))}
              <span className="marks">
                {has.reminders.length > 0 && <i className="reminder-mark" />}
                {has.milestones.length > 0 && <i className="milestone-mark" />}
                {has.tasks.length > 0 && (
                  <i className={!open.length ? "finished-mark" : open.some(isLate) ? "late-mark" : "task-mark"} />
                )}
              </span>
            </button>
          );
        })}
      </div>
      <button type="button" className="button primary wide" onClick={() => setDialog({})}>
        <Icon name="alarm" size={20} /> Add reminder
      </button>
      {calendar.error && (
        <p className="problem" role="alert">
          Some projects are missing here. {calendar.error.message}
        </p>
      )}

      <div key={chosen} className="day-plan">
        <h3>{isToday ? `Today, ${shortDay(chosen)}` : fullDay(chosen)}</h3>
        {entries.length ? (
          <Entries fit={5}>{entries}</Entries>
        ) : (
          <p className="quiet">{calendar.loading ? "Loading…" : "Nothing planned."}</p>
        )}
        {coming.length > 0 && (
          <>
            <h3>{isToday ? "Coming up" : "After that"}</h3>
            <Entries fit={3}>{coming}</Entries>
          </>
        )}
      </div>
      {dialog && <ReminderDialog reminder={dialog.reminder} day={chosen} onClose={() => setDialog(null)} />}
    </section>
  );
}

/** A list that starts short. */
function Entries({ children, fit }: { children: ReactElement[]; fit: number }) {
  const [all, setAll] = useState(false);
  // "1 more" would take as much room as the entry itself.
  const hidden = children.length > fit + 1 ? children.length - fit : 0;
  return (
    <>
      <ul>{all || !hidden ? children : children.slice(0, fit)}</ul>
      {hidden > 0 && (
        <button type="button" className="link" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show less" : `${hidden} more`}
        </button>
      )}
    </>
  );
}

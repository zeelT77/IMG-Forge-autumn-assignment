// One line of the calendar for each kind of thing that has a date.

import { Link } from "react-router";

import type { Milestone, Reminder, Task } from "../api.ts";
import { useReminderDone } from "../data.ts";
import { clock, day as shortDay, dayOf, isLate, isOpen, STATES, today } from "../rules.ts";
import { Icon } from "./icons.tsx";
import { PersonPhoto } from "./PersonCard.tsx";
import { StateDot } from "./small.tsx";

/** With showDay, the line also says when. A list for one day does not need that. */
export function TaskEntry({ task, showDay }: { task: Task; showDay?: boolean }) {
  const late = isLate(task);
  const facts = [STATES[task.state], late && "late", task.assignee?.name ?? "nobody has it"].filter(Boolean).join(", ");
  return (
    <li className={late ? "entry late" : isOpen(task) ? "entry" : "entry finished"}>
      <StateDot state={task.state} />
      <Link to={`/tasks/${task.key}`} data-task title={`${task.key} ${task.title} (${facts})`}>
        <span className="entry-title">{task.title}</span>
        <small>
          {showDay && `${shortDay(task.dueDate!)}, `}
          {task.key}
        </small>
        <span className="sr">, {facts}</span>
      </Link>
      {task.assignee && <PersonPhoto person={task.assignee} />}
    </li>
  );
}

export type DatedMilestone = Milestone & { project: string };

export function MilestoneEntry({ milestone: m, showDay }: { milestone: DatedMilestone; showDay?: boolean }) {
  return (
    <li className="entry milestone">
      <Icon name="flag" size={18} />
      <Link to={`/projects/${m.project}/list?milestone=${m.id}`}>
        <span className="sr">Milestone </span>
        <span className="entry-title">{m.name}</span>
        <small>
          {showDay && `${shortDay(m.dueDate!)}, `}
          {m.project}, {m.tasksDone} of {m.tasksTotal} done
        </small>
      </Link>
    </li>
  );
}

export function ReminderEntry({ reminder, onOpen }: { reminder: Reminder; onOpen: (reminder: Reminder) => void }) {
  const finish = useReminderDone();
  const day = dayOf(reminder.remindAt);
  const over = Date.parse(reminder.remindAt) < Date.now();
  return (
    <li className="entry reminder">
      <input type="checkbox" aria-label={`Done: ${reminder.text}`} checked={false} onChange={() => finish(reminder)} />
      <button type="button" onClick={() => onOpen(reminder)}>
        <span className="entry-title">{reminder.text}</span>
        <small className={over ? "problem" : undefined}>
          {day === today() ? "" : `${shortDay(day)}, `}
          {clock(reminder.remindAt)}
        </small>
      </button>
    </li>
  );
}

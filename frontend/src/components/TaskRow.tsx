import { Link } from "react-router";

import type { Task } from "../api.ts";
import { PullRequestMark } from "./PullRequests.tsx";
import { Due, PriorityName, StateDot } from "./small.tsx";

/** One line for a task, with room for a button. Used where a table would be too much. */
export function TaskRow({ task, children }: { task: Task; children?: React.ReactNode }) {
  return (
    <li className="task-row">
      <StateDot state={task.state} />
      <Link to={`/tasks/${task.key}`} data-task>
        <span className="key">{task.key}</span> {task.title}
      </Link>
      <span className="facts">
        {task.openBlockers > 0 && <span className="chip">Waits for {task.openBlockers}</span>}
        <PullRequestMark task={task} />
        {task.checklistTotal > 0 && (
          <span className="quiet">
            {task.checklistDone}/{task.checklistTotal}
          </span>
        )}
        <Due task={task} />
        <PriorityName priority={task.priority} />
      </span>
      {children}
    </li>
  );
}

import { Link } from "react-router";

import type { Task } from "../api.ts";
import { TYPES, when } from "../rules.ts";
import { PersonName } from "./PersonCard.tsx";
import { Due, LabelChip, PriorityName, StateName } from "./small.tsx";

export function TaskTable({ tasks }: { tasks: Task[] }) {
  return (
    <div className="table">
      <table>
        <thead>
          <tr>
            <th>Key</th>
            <th>Title</th>
            <th>State</th>
            <th>Priority</th>
            <th>Type</th>
            <th>Assignee</th>
            <th>Due</th>
            <th>Updated</th>
          </tr>
        </thead>
        <tbody>
          {tasks.map((task) => (
            <tr key={task.key}>
              <td className="quiet">{task.key}</td>
              <td>
                {/* The link stretches over the whole row, see styles.css. */}
                <Link to={`/tasks/${task.key}`} data-task>
                  {task.title}
                </Link>{" "}
                {task.labels.map((l) => (
                  <LabelChip key={l.id} label={l} />
                ))}
              </td>
              <td>
                <StateName state={task.state} />
              </td>
              <td>
                <PriorityName priority={task.priority} />
              </td>
              <td>{TYPES[task.type]}</td>
              <td>{task.assignee ? <PersonName person={task.assignee} /> : <span className="quiet">Nobody</span>}</td>
              <td>
                <Due task={task} />
              </td>
              <td className="quiet">{when(task.updatedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

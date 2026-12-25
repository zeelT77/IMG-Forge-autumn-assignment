import { type FormEvent } from "react";
import { Link } from "react-router";

import { api, type Task } from "../api.ts";
import { projectOf, taskKeys, useAction, useTasks } from "../data.ts";
import { isOpen, STATES } from "../rules.ts";
import { ConfirmButton, StateDot } from "./small.tsx";

interface Props {
  task: Task;
  blockedBy: Task[];
  blocks: Task[];
  canEdit: boolean;
}

/** Which tasks have to be finished first, and which ones wait for this one. */
export function Dependencies({ task, blockedBy, blocks, canEdit }: Props) {
  const action = useAction();
  const refresh = taskKeys(task.key);
  if (!canEdit && !blockedBy.length && !blocks.length) return null;

  return (
    <section aria-label="Dependencies" className="dependencies">
      {blockedBy.length > 0 && (
        <>
          <h3>Waits for</h3>
          <ul>
            {blockedBy.map((other) => (
              <Line key={other.key} task={other}>
                {canEdit && (
                  <ConfirmButton
                    label="Remove"
                    sure="Yes, don't wait"
                    onConfirm={() => action.mutate({ run: () => api.removeBlocker(task, other.key), refresh })}
                  />
                )}
              </Line>
            ))}
          </ul>
        </>
      )}
      {blocks.length > 0 && (
        <>
          <h3>Others wait for this</h3>
          <ul>
            {blocks.map((other) => (
              <Line key={other.key} task={other} />
            ))}
          </ul>
        </>
      )}
      {canEdit && <AddBlocker task={task} known={blockedBy} />}
    </section>
  );
}

function Line({ task, children }: { task: Task; children?: React.ReactNode }) {
  return (
    <li>
      <StateDot state={task.state} />
      <Link to={`/tasks/${task.key}`} title={STATES[task.state]}>
        <span className="key">{task.key}</span> <span className={isOpen(task) ? undefined : "ticked"}>{task.title}</span>
      </Link>
      {children}
    </li>
  );
}

function AddBlocker({ task, known }: { task: Task; known: Task[] }) {
  const action = useAction();
  const others = useTasks(projectOf(task.key)).data?.filter(
    (t) => t.key !== task.key && isOpen(t) && !known.some((k) => k.key === t.key),
  );
  if (!others?.length) return null;

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const blocker = String(new FormData(form).get("blocker"));
    action.mutate(
      { run: () => api.addBlocker(task, blocker), refresh: taskKeys(task.key) },
      { onSuccess: () => form.reset() },
    );
  }

  return (
    <form className="add-line" onSubmit={add}>
      <select name="blocker" aria-label="Task to wait for" required defaultValue="">
        <option value="" disabled>
          Wait for another task…
        </option>
        {others.map((t) => (
          <option key={t.key} value={t.key}>
            {t.key} {t.title}
          </option>
        ))}
      </select>
      <button type="submit" className="button" disabled={action.isPending}>
        Add
      </button>
    </form>
  );
}

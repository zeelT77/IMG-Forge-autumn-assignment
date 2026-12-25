import { type FormEvent, useState } from "react";

import { api, type ChecklistItem, type Task } from "../api.ts";
import { taskKeys, useAction } from "../data.ts";
import { listItems } from "../rules.ts";
import { Bar } from "./small.tsx";

export function Checklist({ task, items, canEdit }: { task: Task; items: ChecklistItem[]; canEdit: boolean }) {
  const action = useAction();
  // On its own, so that a tick that is still being saved does not hold up Enter.
  const adding = useAction();
  const [text, setText] = useState("");
  // Shows a tick at once. The server's answer replaces it a moment later.
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const isDone = (item: ChecklistItem) => ticked[item.id] ?? item.done;
  const refresh = taskKeys(task.key);
  const criteria = listItems(task.acceptanceCriteria);
  if (!canEdit && !items.length) return null;

  function add(event: FormEvent) {
    event.preventDefault();
    if (!text.trim()) return;
    adding.mutate({ run: () => api.addItem(task, text), refresh }, { onSuccess: () => setText("") });
  }

  async function copyCriteria() {
    for (const line of criteria) await api.addItem(task, line.replace(/[*_`]/g, "").slice(0, 200));
  }

  function tick(item: ChecklistItem, done: boolean) {
    setTicked((old) => ({ ...old, [item.id]: done }));
    action.mutate(
      { run: () => api.updateItem(task, item.id, { done }), refresh },
      { onSettled: () => setTicked(({ [item.id]: _, ...others }) => others) },
    );
  }

  const done = items.filter(isDone).length;
  return (
    <section aria-label="Checklist" className="checklist">
      <h3>
        Checklist{" "}
        {items.length > 0 && (
          <span className="count">
            {done} of {items.length}
          </span>
        )}
      </h3>
      {items.length > 0 && <Bar value={done} of={items.length} label="Checklist" />}
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <label className="check">
              <input
                type="checkbox"
                checked={isDone(item)}
                disabled={!canEdit}
                onChange={(event) => tick(item, event.target.checked)}
              />
              <span className={isDone(item) ? "ticked" : undefined}>{item.text}</span>
            </label>
            {canEdit && (
              <button
                type="button"
                className="link"
                aria-label={`Remove ${item.text}`}
                onClick={() => action.mutate({ run: () => api.removeItem(task, item.id), refresh })}
              >
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
      {canEdit && (
        <form className="add-line" onSubmit={add}>
          <input
            aria-label="New checklist item"
            placeholder="Add a step"
            maxLength={200}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <button type="submit" className="button" disabled={!text.trim() || adding.isPending}>
            Add
          </button>
        </form>
      )}
      {canEdit && !items.length && criteria.length > 0 && (
        <button
          type="button"
          className="link"
          disabled={action.isPending}
          onClick={() => action.mutate({ run: copyCriteria, refresh })}
        >
          Make a checklist from the acceptance criteria
        </button>
      )}
    </section>
  );
}

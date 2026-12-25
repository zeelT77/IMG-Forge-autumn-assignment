import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useNavigate } from "react-router";

import { api, type NewTask, type Priority, type TaskType } from "../api.ts";
import { useProject } from "../data.ts";
import { ESTIMATES, keysOf, PRIORITIES, TYPES } from "../rules.ts";
import { Dialog, sendOnCtrlEnter } from "./small.tsx";
import { toast } from "./Toasts.tsx";

export function NewTaskDialog({ project, onClose }: { project: string; onClose: () => void }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState("");
  const details = useProject(project).data;

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const form = new FormData(element);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    const task: NewTask = {
      title: text("title"),
      acceptanceCriteria: text("criteria"),
      description: text("description"),
      priority: text("priority") as Priority,
      type: text("type") as TaskType,
      dueDate: text("due"),
      estimate: Number(text("estimate")),
      milestoneId: text("milestone"),
      labelIds: form.getAll("label").map(String),
    };
    setSending(true);
    try {
      const created = await api.createTask(project, task);
      await Promise.all([
        client.invalidateQueries({ queryKey: ["tasks", project] }),
        client.invalidateQueries({ queryKey: ["project", project] }),
      ]);
      toast(`Created ${created.key}`);
      if (form.get("another")) {
        // Planning often means writing many tasks in a row. Keep everything
        // except the texts, because the next one is probably similar.
        for (const name of ["title", "criteria", "description"]) {
          (element.elements.namedItem(name) as HTMLInputElement).value = "";
        }
        (element.elements.namedItem("title") as HTMLInputElement).focus();
        setProblem("");
        setSending(false);
        return;
      }
      onClose();
      navigate(`/tasks/${created.key}`);
    } catch (error) {
      setProblem((error as Error).message);
      setSending(false);
    }
  }

  return (
    <Dialog label="New task" className="roomy" onClose={onClose}>
      <form className="stack" onSubmit={create} onKeyDown={sendOnCtrlEnter}>
        <h2>New task in {project}</h2>
        <label>
          Title
          <input name="title" required autoFocus autoComplete="off" />
        </label>
        <label>
          Acceptance criteria
          <textarea name="criteria" rows={4} placeholder={"- Works on a phone\n- The choice is remembered"} />
          <small>What must be true when it is done. One per line, starting with a dash.</small>
        </label>
        <label>
          Description
          <textarea name="description" rows={3} />
        </label>
        <div className="row four">
          <label>
            Priority
            <select name="priority" defaultValue="medium">
              {keysOf(PRIORITIES).map((p) => (
                <option key={p} value={p}>
                  {PRIORITIES[p]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Type
            <select name="type" defaultValue="feature">
              {keysOf(TYPES).map((t) => (
                <option key={t} value={t}>
                  {TYPES[t]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Estimate
            <select name="estimate" defaultValue="0">
              <option value="0">Not yet</option>
              {Object.entries(ESTIMATES).map(([size, text]) => (
                <option key={size} value={size}>
                  {text}
                </option>
              ))}
            </select>
          </label>
          <label>
            Due date
            <input type="date" name="due" />
          </label>
        </div>
        {!!details?.milestones.length && (
          <label>
            Milestone
            <select name="milestone" defaultValue="">
              <option value="">None</option>
              {details.milestones.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {!!details?.labels.length && (
          <fieldset className="choices">
            <legend>Labels</legend>
            {details.labels.map((l) => (
              <label key={l.id}>
                <input type="checkbox" name="label" value={l.id} /> {l.name}
              </label>
            ))}
          </fieldset>
        )}
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
        <div className="actions">
          <label className="check">
            <input type="checkbox" name="another" /> Create another
          </label>
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={sending}>
            Create task
          </button>
        </div>
      </form>
    </Dialog>
  );
}

import { type FormEvent } from "react";
import { useNavigate } from "react-router";

import { api, type Me } from "../api.ts";
import { useAction, useDirectory } from "../data.ts";
import { Dialog, sendOnCtrlEnter } from "./small.tsx";

export function NewProjectDialog({ me, onClose }: { me: Me; onClose: () => void }) {
  const navigate = useNavigate();
  const people = useDirectory().data?.filter((m) => m.status === "active") ?? [];
  const action = useAction();

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    const project = {
      name: text("name"),
      key: text("key").toUpperCase(),
      description: text("description"),
      githubRepo: text("repo"),
      leadId: text("lead"),
    };
    action.mutate(
      { run: () => api.createProject(project), refresh: [["projects"]], done: `Created ${project.name}` },
      {
        onSuccess: () => {
          onClose();
          navigate(`/projects/${project.key}/members`);
        },
      },
    );
  }

  return (
    <Dialog label="New project" onClose={onClose}>
      <form className="stack" onSubmit={create} onKeyDown={sendOnCtrlEnter}>
        <h2>New project</h2>
        <div className="row">
          <label>
            Name
            <input name="name" required autoFocus autoComplete="off" placeholder="Noticeboard" />
          </label>
          <label>
            Key
            <input
              name="key"
              required
              autoComplete="off"
              placeholder="NB"
              pattern="[A-Za-z][A-Za-z0-9]{1,9}"
              title="2 to 10 letters or digits"
            />
            <small>Starts every task's name, such as NB-1. It cannot change later.</small>
          </label>
        </div>
        <label>
          Lead
          <select name="lead" required defaultValue={me.id} key={people.length}>
            {people.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
          <small>The lead becomes a mentor of the project.</small>
        </label>
        <label>
          Description
          <textarea name="description" rows={2} />
        </label>
        <label>
          GitHub repository
          <input name="repo" autoComplete="off" placeholder="owner/repo" />
        </label>
        <div className="actions">
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={action.isPending}>
            Create project
          </button>
        </div>
      </form>
    </Dialog>
  );
}

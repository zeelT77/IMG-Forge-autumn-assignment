// Labels and milestones for mentors, and the project itself for admins.

import { type FormEvent, useState } from "react";
import { useOutletContext, useParams } from "react-router";

import { api, type Me, type Milestone, type ProjectDetails } from "../api.ts";
import { ProjectHeader } from "../components/ProjectHeader.tsx";
import { ConfirmButton, LabelChip, Loading, Problem } from "../components/small.tsx";
import { useAction, useMembers, useProject } from "../data.ts";
import { accessIn, day, LABEL_COLORS } from "../rules.ts";

export function ProjectSettings() {
  const project = useParams().project!;
  const me = useOutletContext<Me>();
  const details = useProject(project);
  const members = useMembers(project);
  if (details.error && !details.data) return <Problem error={details.error} retry={details.refetch} />;

  return (
    <>
      <ProjectHeader project={project} page="Project settings" canCreate={false} />
      {!details.data || !members.data ? (
        <Loading />
      ) : !accessIn(me, members.data).manage ? (
        <p className="empty">Only mentors of this project can change its settings.</p>
      ) : (
        <div className="page settings">
          <Labels project={project} labels={details.data.labels} />
          <Milestones project={project} milestones={details.data.milestones} />
          {me.isAdmin && <Details key={project} details={details.data} />}
        </div>
      )}
    </>
  );
}

function Labels({ project, labels }: { project: string; labels: ProjectDetails["labels"] }) {
  const action = useAction();
  const [color, setColor] = useState("teal");
  const refresh = [["project", project], ["tasks", project], ["task"]];

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const name = String(new FormData(form).get("name")).trim();
    action.mutate({ run: () => api.createLabel(project, name, color), refresh }, { onSuccess: () => form.reset() });
  }

  return (
    <section className="panel stack">
      <h2>Labels</h2>
      {labels.length > 0 && (
        <ul className="list">
          {labels.map((l) => (
            <li key={l.id}>
              <LabelChip label={l} />
              <ConfirmButton
                label="Delete"
                sure="Yes, also take it off its tasks"
                onConfirm={() => action.mutate({ run: () => api.deleteLabel(project, l.id), refresh, done: "Label deleted" })}
              />
            </li>
          ))}
        </ul>
      )}
      <form className="stack" onSubmit={create}>
        <label>
          New label
          <input name="name" required maxLength={40} autoComplete="off" placeholder="Backend" />
        </label>
        <fieldset className="choices colors">
          <legend>Color</legend>
          {LABEL_COLORS.map((c) => (
            <label key={c}>
              <input type="radio" name="color" checked={color === c} onChange={() => setColor(c)} />
              <span className={`chip label ${c}`}>{c}</span>
            </label>
          ))}
        </fieldset>
        <div className="actions">
          <button type="submit" className="button" disabled={action.isPending}>
            Add label
          </button>
        </div>
      </form>
    </section>
  );
}

function Milestones({ project, milestones }: { project: string; milestones: Milestone[] }) {
  const action = useAction();
  const [editing, setEditing] = useState<string | null>(null);
  const refresh = [["project", project], ["tasks", project], ["task"]];

  const save = (id: string | null) => (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const name = String(data.get("name")).trim();
    const dueDate = String(data.get("due"));
    action.mutate(
      {
        run: () => (id ? api.updateMilestone(project, id, name, dueDate) : api.createMilestone(project, name, dueDate)),
        refresh,
      },
      {
        onSuccess: () => {
          form.reset();
          setEditing(null);
        },
      },
    );
  };
  const fields = (m?: Milestone) => (
    <div className="row">
      <label>
        {m ? "Name" : "New milestone"}
        <input name="name" required maxLength={40} autoComplete="off" placeholder="Final demo" defaultValue={m?.name} />
      </label>
      <label>
        Due date
        <input type="date" name="due" defaultValue={m?.dueDate ?? ""} />
      </label>
    </div>
  );

  return (
    <section className="panel stack">
      <h2>Milestones</h2>
      {milestones.length > 0 && (
        <ul className="list">
          {milestones.map((m) =>
            editing === m.id ? (
              <li key={m.id}>
                <form className="stack grow" onSubmit={save(m.id)}>
                  {fields(m)}
                  <div className="actions">
                    <button type="button" className="button" onClick={() => setEditing(null)}>
                      Cancel
                    </button>
                    <button type="submit" className="button primary" disabled={action.isPending}>
                      Save
                    </button>
                  </div>
                </form>
              </li>
            ) : (
              <li key={m.id}>
                <div>
                  <strong>{m.name}</strong>
                  <small>
                    {m.dueDate ? `Due ${day(m.dueDate)}` : "No due date"}. {m.tasksDone} of {m.tasksTotal} tasks done.
                  </small>
                </div>
                <button type="button" className="link" onClick={() => setEditing(m.id)}>
                  Edit
                </button>
                <ConfirmButton
                  label="Delete"
                  sure="Yes, its tasks stay"
                  onConfirm={() =>
                    action.mutate({ run: () => api.deleteMilestone(project, m.id), refresh, done: "Milestone deleted" })
                  }
                />
              </li>
            ),
          )}
        </ul>
      )}
      <form className="stack" onSubmit={save(null)}>
        {fields()}
        <div className="actions">
          <button type="submit" className="button" disabled={action.isPending}>
            Add milestone
          </button>
        </div>
      </form>
    </section>
  );
}

function Details({ details }: { details: ProjectDetails }) {
  const { project } = details;
  const action = useAction();
  const members = useMembers(project.key).data?.filter((m) => !m.hasLeft) ?? [];
  const refresh = [["project", project.key], ["projects"], ["members", project.key]];
  const archived = project.status === "archived";

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const text = (name: string) => String(data.get(name) ?? "").trim();
    const changes = {
      name: text("name"),
      description: text("description"),
      githubRepo: text("repo"),
      leadId: text("lead"),
    };
    action.mutate({ run: () => api.updateProject(project.key, changes), refresh, done: "Project saved" });
  }

  return (
    <section className="panel stack">
      <h2>Project</h2>
      <form className="stack" onSubmit={save}>
        <div className="row">
          <label>
            Name
            <input name="name" required defaultValue={project.name} autoComplete="off" />
          </label>
          <label>
            Lead
            <select name="lead" defaultValue={project.lead?.id}>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label>
          Description
          <textarea name="description" rows={2} defaultValue={project.description} />
        </label>
        <label>
          GitHub repository
          <input name="repo" defaultValue={project.githubRepo ?? ""} placeholder="owner/repo" autoComplete="off" />
        </label>
        <div className="actions">
          <button type="submit" className="button" disabled={action.isPending}>
            Save project
          </button>
        </div>
      </form>
      <p>
        {archived ? "This project is archived: everyone can read it, and nobody can change its tasks. " : ""}
        <ConfirmButton
          label={archived ? "Open it again" : "Archive this project"}
          sure={archived ? "Yes, open it" : "Yes, make it read-only"}
          onConfirm={() =>
            action.mutate({
              run: () => api.updateProject(project.key, { status: archived ? "active" : "archived" }),
              refresh,
              done: archived ? "Project opened again" : "Project archived",
            })
          }
        />
      </p>
    </section>
  );
}

import { type FormEvent, useState } from "react";
import { Link, useOutletContext, useParams } from "react-router";

import { api, type Me, type Priority, type ProjectMember, type State, type Task, type TaskType } from "../api.ts";
import { Checklist } from "../components/Checklist.tsx";
import { Comments } from "../components/Comments.tsx";
import { Dependencies } from "../components/Dependencies.tsx";
import { PullRequests } from "../components/PullRequests.tsx";
import { PersonName } from "../components/PersonCard.tsx";
import {
  copy,
  Due,
  LabelChip,
  Loading,
  PriorityName,
  Problem,
  sendOnCtrlEnter,
  StateName,
  Text,
} from "../components/small.tsx";
import { Tick } from "../components/Tick.tsx";
import { Timeline } from "../components/Timeline.tsx";
import { projectOf, taskKeys, useAction, useMembers, useProject, useProjects, useTask } from "../data.ts";
import {
  type Access,
  accessIn,
  branchName,
  ESTIMATES,
  isOpen,
  keysOf,
  moveTask,
  PRIORITIES,
  STATES,
  statesFor,
  TYPES,
  warningAbout,
} from "../rules.ts";
import { useShortcuts } from "../shortcuts.ts";

export function TaskPage() {
  const key = useParams().task!.toUpperCase();
  const project = projectOf(key);
  const me = useOutletContext<Me>();
  const details = useTask(key);
  const members = useMembers(project);
  const projectName = useProjects().data?.find((p) => p.key === project)?.name ?? project;
  const [editing, setEditing] = useState(false);
  const { manage } = accessIn(me, members.data);
  const loaded = details.data?.task;
  useShortcuts({
    e: manage && (() => setEditing(true)),
    y: loaded && (() => void copy(branchName(loaded), "Branch name")),
  });

  if (details.error && !details.data) return <Problem error={details.error} retry={details.refetch} />;
  if (!details.data) return <Loading />;

  const { task, comments, timeline, checklist, blockedBy, blocks } = details.data;
  const access = { manage };
  const canWork = manage || task.assignee?.id === me.id;
  return (
    <>
      <header className="bar">
        <h1>
          <Link to={`/projects/${project}/board`}>{projectName}</Link> / <strong>{task.key}</strong>
        </h1>
        {access.manage && !editing && (
          <button type="button" className="button push" title="Press E" onClick={() => setEditing(true)}>
            Edit
          </button>
        )}
      </header>
      <div className="task">
        <div className="task-main">
          {editing ? (
            <EditTask task={task} onClose={() => setEditing(false)} />
          ) : (
            <>
              <h2 className="title">{task.title}</h2>
              {task.description && <Text>{task.description}</Text>}
              <section className="panel">
                <h3>Acceptance criteria</h3>
                {task.acceptanceCriteria ? (
                  <Text>{task.acceptanceCriteria}</Text>
                ) : (
                  <p className="quiet">None written yet.</p>
                )}
              </section>
            </>
          )}
          <Checklist key={`checklist ${task.key}`} task={task} items={checklist} canEdit={canWork} />
          <Dependencies task={task} blockedBy={blockedBy} blocks={blocks} canEdit={manage} />
          <div className="side-by-side">
            <Comments key={task.key} task={task} comments={comments} members={members.data ?? []} access={access} />
            <Timeline activities={timeline} />
          </div>
        </div>
        <aside className="task-side" aria-label="Details and actions">
          {/* The next step comes first, so nobody has to scroll for it. */}
          <Actions task={task} me={me} access={access} members={members.data ?? []} />
          <PullRequests task={task} />
          <Properties task={task} me={me} access={access} members={members.data ?? []} />
          {isOpen(task) && !task.pullRequests.length && <Branch task={task} canConnect={manage} />}
          {access.manage && isOpen(task) && task.assignee && (
            <details className="other">
              <summary>Hand to someone else</summary>
              <Handoff key={task.assignee.id} task={task} members={members.data ?? []} />
            </details>
          )}
        </aside>
      </div>
    </>
  );
}

function EditTask({ task, onClose }: { task: Task; onClose: () => void }) {
  const action = useAction();
  // The version from when editing started. If the task changes meanwhile,
  // saving is refused, and nobody's work is lost.
  const [original] = useState(task);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    const changes = {
      title: text("title"),
      description: text("description"),
      acceptanceCriteria: text("criteria"),
    };
    action.mutate(
      { run: () => api.updateTask(original, changes), refresh: taskKeys(task.key), done: "Saved" },
      { onSuccess: onClose },
    );
  }

  return (
    <form className="stack" onSubmit={save} onKeyDown={sendOnCtrlEnter}>
      <label>
        Title
        <input name="title" defaultValue={task.title} required autoFocus autoComplete="off" />
      </label>
      <label>
        Description
        <textarea name="description" rows={4} defaultValue={task.description} />
      </label>
      <label>
        Acceptance criteria
        <textarea name="criteria" rows={5} defaultValue={task.acceptanceCriteria} />
      </label>
      {task.version !== original.version && (
        <p className="problem" role="alert">
          Someone changed this task while you were editing. Copy your text, cancel, and start again from their version.
        </p>
      )}
      <div className="actions">
        <button type="button" className="button" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="button primary" disabled={action.isPending}>
          Save
        </button>
      </div>
    </form>
  );
}

function Properties(props: { task: Task; me: Me; access: Access; members: ProjectMember[] }) {
  const { task, me, access, members } = props;
  const details = useProject(projectOf(task.key)).data;
  const action = useAction();
  const states = statesFor(task, me, access);
  const mentors = members.filter((m) => m.roles.includes("mentor") && !m.hasLeft);

  const save = (run: () => Promise<unknown>, done: string) =>
    action.mutate({ run, refresh: taskKeys(task.key), done });
  const select = <K extends string>(
    label: string,
    value: K,
    options: [K, string][],
    change: (value: K) => Promise<unknown>,
  ) => (
    <select
      aria-label={label}
      value={value}
      disabled={action.isPending}
      onChange={(event) => {
        const chosen = event.target.value as K;
        const name = options.find(([option]) => option === chosen)?.[1];
        save(() => change(chosen), `${label}: ${name}`);
      }}
    >
      {options.map(([option, name]) => (
        <option key={option} value={option}>
          {name}
        </option>
      ))}
    </select>
  );
  const named = <K extends string>(keys: K[], names: Record<K, string>) => keys.map((k): [K, string] => [k, names[k]]);
  const nothing = <span className="quiet">None</span>;

  return (
    <dl className="properties">
      <dt>State</dt>
      <dd>
        {states.length > 1 ? (
          select<State>("State", task.state, named(states, STATES), (state) => moveTask(task, state))
        ) : (
          <StateName state={task.state} />
        )}
      </dd>
      <dt>Assignee</dt>
      <dd>{task.assignee ? <PersonName person={task.assignee} /> : <span className="quiet">Nobody</span>}</dd>
      <dt>Reviewer</dt>
      <dd>
        {access.manage ? (
          select(
            "Reviewer",
            task.reviewer?.id ?? "",
            [["", "Any mentor"], ...mentors.map((m): [string, string] => [m.id, m.name])],
            (reviewerId) => api.updateTask(task, { reviewerId }),
          )
        ) : task.reviewer ? (
          <PersonName person={task.reviewer} />
        ) : (
          <span className="quiet">Any mentor</span>
        )}
      </dd>
      <dt>Priority</dt>
      <dd>
        {access.manage ? (
          select<Priority>("Priority", task.priority, named(keysOf(PRIORITIES), PRIORITIES), (priority) =>
            api.updateTask(task, { priority }),
          )
        ) : (
          <PriorityName priority={task.priority} />
        )}
      </dd>
      <dt>Type</dt>
      <dd>
        {access.manage
          ? select<TaskType>("Type", task.type, named(keysOf(TYPES), TYPES), (type) => api.updateTask(task, { type }))
          : TYPES[task.type]}
      </dd>
      <dt>Estimate</dt>
      <dd>
        {access.manage
          ? select("Estimate", String(task.estimate ?? 0), [["0", "Not yet"], ...Object.entries(ESTIMATES)], (size) =>
              api.updateTask(task, { estimate: Number(size) }),
            )
          : task.estimate
            ? ESTIMATES[task.estimate]
            : nothing}
      </dd>
      <dt>Due</dt>
      <dd className="due">
        {access.manage && (
          <DueDate
            key={task.dueDate}
            value={task.dueDate ?? ""}
            onSave={(dueDate) =>
              save(() => api.updateTask(task, { dueDate }), dueDate ? "Due date saved" : "Due date removed")
            }
          />
        )}
        {task.dueDate ? <Due task={task} /> : !access.manage && nothing}
      </dd>
      <dt>Milestone</dt>
      <dd>
        {access.manage && details?.milestones.length
          ? select(
              "Milestone",
              task.milestone?.id ?? "",
              [["", "None"], ...details.milestones.map((m): [string, string] => [m.id, m.name])],
              (milestoneId) => api.updateTask(task, { milestoneId }),
            )
          : (task.milestone?.name ?? nothing)}
      </dd>
      <dt>Labels</dt>
      <dd>
        <div className="chips">
          {task.labels.map((l) => (
            <LabelChip key={l.id} label={l} />
          ))}
          {!task.labels.length && !(access.manage && details?.labels.length) && nothing}
        </div>
        {access.manage && !!details?.labels.length && (
          <details className="picker">
            <summary>Change labels</summary>
            {details.labels.map((l) => {
              const ids = task.labels.map((t) => t.id);
              return (
                <label key={l.id} className="check">
                  <input
                    type="checkbox"
                    checked={ids.includes(l.id)}
                    disabled={action.isPending}
                    onChange={(event) => {
                      const labelIds = event.target.checked ? [...ids, l.id] : ids.filter((id) => id !== l.id);
                      save(() => api.updateTask(task, { labelIds }), "Labels saved");
                    }}
                  />
                  {l.name}
                </label>
              );
            })}
          </details>
        )}
      </dd>
      <dt>Created by</dt>
      <dd>{task.createdBy && <PersonName person={task.createdBy} />}</dd>
    </dl>
  );
}

function DueDate({ value, onSave }: { value: string; onSave: (date: string) => void }) {
  const [date, setDate] = useState(value);
  return (
    <>
      <input
        type="date"
        aria-label="Due date"
        value={date}
        onChange={(event) => {
          const chosen = event.target.value;
          setDate(chosen);
          // While someone types a year, the browser reports 0002, 0020 and 0202 first.
          if (chosen >= "2000") onSave(chosen);
        }}
      />
      {value && (
        <button type="button" className="link" onClick={() => onSave("")}>
          Remove
        </button>
      )}
    </>
  );
}

/** Every branch starts with the task's key. That is how a pull request finds its task. */
function Branch({ task, canConnect }: { task: Task; canConnect: boolean }) {
  const project = projectOf(task.key);
  const repo = useProject(project).data?.project.githubRepo;
  const name = branchName(task);
  return (
    <section className="branch" aria-label="Git branch">
      <h3>Branch</h3>
      <code>{name}</code>
      <div className="actions">
        <button type="button" className="button" title="Press Y" onClick={() => copy(name, "Branch name")}>
          Copy name
        </button>
        <button type="button" className="button" onClick={() => copy(`git switch -c ${name}`, "Git command")}>
          Copy git command
        </button>
      </div>
      {repo ? (
        <p className="quiet">Open a pull request in {repo} from this branch, and it shows up here.</p>
      ) : (
        canConnect && (
          <p className="quiet">
            To see pull requests here, add the GitHub repository in the{" "}
            <Link to={`/projects/${project}/settings`}>project settings</Link>.
          </p>
        )
      )}
    </section>
  );
}

function Actions(props: { task: Task; me: Me; access: Access; members: ProjectMember[] }) {
  const { task, me, access, members } = props;
  const action = useAction();
  const open = isOpen(task);
  const canSubmit = open && task.state !== "in_review" && task.assignee?.id === me.id;
  const unticked = task.checklistTotal - task.checklistDone;
  return (
    <>
      {canSubmit && (
        <button
          type="button"
          className="button primary wide"
          disabled={action.isPending}
          onClick={() =>
            action.mutate({ run: () => api.submit(task), refresh: taskKeys(task.key), done: "Submitted for review" })
          }
        >
          Submit for review
        </button>
      )}
      {canSubmit && unticked > 0 && (
        <p className="quiet">
          {unticked} {unticked === 1 ? "step" : "steps"} of the checklist {unticked === 1 ? "is" : "are"} still open.
        </p>
      )}
      {task.state === "in_review" && !access.manage && (
        <p className="stamp waiting">
          <span className="pulse" aria-hidden="true" /> Waiting for {task.reviewer?.name ?? "a mentor"} to review
        </p>
      )}
      {task.state === "done" && (
        <p className="stamp">
          <Tick size={30} /> Approved and done
        </p>
      )}
      {access.manage && task.state === "in_review" && <Decision task={task} />}
      {access.manage && open && !task.assignee && <Handoff task={task} members={members} />}
    </>
  );
}

function Decision({ task }: { task: Task }) {
  const action = useAction();
  const [note, setNote] = useState("");
  const warning = warningAbout(task);
  const decide = (run: () => Promise<unknown>, done: string) =>
    action.mutate({ run, refresh: taskKeys(task.key), done }, { onSuccess: () => setNote("") });

  return (
    <section className="panel stack">
      <h3>Your decision</h3>
      {warning && <p className="problem">{warning}</p>}
      <label>
        Note to {task.assignee?.name ?? "the developer"}
        <textarea
          rows={3}
          value={note}
          placeholder="What is good, or what should change?"
          onChange={(event) => setNote(event.target.value)}
        />
      </label>
      <button
        type="button"
        className="button primary wide"
        disabled={action.isPending}
        onClick={() => decide(() => api.approve(task, note.trim()), `${task.key} approved`)}
      >
        Approve
      </button>
      <button
        type="button"
        className="button wide"
        disabled={action.isPending || !note.trim()}
        title={note.trim() ? undefined : "Write in the note what should change"}
        onClick={() => decide(() => api.requestChanges(task, note.trim()), "Changes requested")}
      >
        Request changes
      </button>
      {!note.trim() && <small>To request changes, write in the note what should change.</small>}
    </section>
  );
}

function Handoff({ task, members }: { task: Task; members: ProjectMember[] }) {
  const action = useAction();
  const developers = members.filter((m) => m.roles.includes("developer") && !m.hasLeft && m.id !== task.assignee?.id);

  function handOff(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const developer = developers.find((m) => m.id === form.get("assignee"));
    if (!developer) return;
    const note = String(form.get("note") ?? "").trim();
    action.mutate({
      refresh: taskKeys(task.key),
      run: () => api.handoff(task, developer.id, note),
      done: `Handed to ${developer.name}`,
    });
  }

  if (!developers.length) {
    return (
      <p className="quiet">
        {task.assignee ? "This project has no other developer." : "This project has no developer to hand the task to yet."}
      </p>
    );
  }
  return (
    <form className="panel stack" onSubmit={handOff} onKeyDown={sendOnCtrlEnter}>
      <h3>{task.assignee ? "New developer" : "Hand off"}</h3>
      <label>
        Developer
        <select name="assignee" required defaultValue="">
          <option value="" disabled>
            Choose a person
          </option>
          {developers.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Note
        <textarea name="note" rows={2} placeholder="What should they know to start?" />
      </label>
      <button type="submit" className="button primary wide" disabled={action.isPending}>
        Hand off
      </button>
    </form>
  );
}

// The start page answers one question: what should I do now?

import { Link, useOutletContext } from "react-router";

import type { Me, State, Task } from "../api.ts";
import { DayPlanner } from "../components/DayPlanner.tsx";
import { PersonPhoto } from "../components/PersonCard.tsx";
import { Bar, Loading, Problem } from "../components/small.tsx";
import { Sparks } from "../components/Sparks.tsx";
import { TaskRow } from "../components/TaskRow.tsx";
import { taskKeys, useAction, useMyTasks, useNotifications, useProject, useProjects } from "../data.ts";
import { announce, daysUntil, moveTask, STATES, timeLeft, when } from "../rules.ts";

const SOON = 2; // days

export function Today() {
  const me = useOutletContext<Me>();
  const mine = useMyTasks();
  if (mine.error && !mine.data) return <Problem error={mine.error} retry={mine.refetch} />;

  const hour = new Date().getHours();
  const greeting = hour < 5 ? "Hello" : hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  return (
    <div className="today">
      <div className="today-main">
        <header className="hello">
          <h1>
            {greeting}
            {me.name && `, ${me.name.split(" ")[0]}`}
          </h1>
          <p>{mine.data && summary(mine.data.tasks, mine.data.toReview)}</p>
          <Sparks />
        </header>
        {mine.data ? <Work tasks={mine.data.tasks} toReview={mine.data.toReview} /> : <Loading />}
      </div>
      <RightBar />
    </div>
  );
}

const isUrgent = (task: Task) => task.dueDate !== null && daysUntil(task.dueDate) <= SOON;

function summary(tasks: Task[], toReview: Task[]): string {
  const late = tasks.filter((t) => t.dueDate && daysUntil(t.dueDate) < 0).length;
  const parts = [
    toReview.length && `${toReview.length} to review`,
    late && `${late} late`,
    tasks.length && `${tasks.length} open ${tasks.length === 1 ? "task" : "tasks"}`,
  ].filter(Boolean);
  return parts.length ? `You have ${parts.join(", ")}.` : "Nothing is waiting for you.";
}

function Work({ tasks, toReview }: { tasks: Task[]; toReview: Task[] }) {
  // Each task is shown once, in the first group that fits.
  const left = new Set(tasks);
  const take = (fits: (task: Task) => boolean) => {
    const group = [...left].filter(fits);
    for (const task of group) left.delete(task);
    return group;
  };
  const inReview = take((t) => t.state === "in_review");
  const waiting = take((t) => t.state === "blocked" || (t.openBlockers > 0 && t.state !== "in_progress"));
  const urgent = take(isUrgent).sort((a, b) => a.dueDate!.localeCompare(b.dueDate!));
  const started = take((t) => t.state === "in_progress");
  const next = take(() => true);

  if (!tasks.length && !toReview.length) {
    return (
      <section className="empty">
        <p>No task is assigned to you, and nothing waits for your review.</p>
        <p>When a mentor hands you a task, it appears here and in your inbox.</p>
      </section>
    );
  }
  return (
    <div className="groups">
      <Group title="Waiting for your review" tone="in_review" tasks={toReview} />
      <Group title="Due soon" tone="blocked" tasks={urgent} />
      <Group title="In progress" tone="in_progress" tasks={started} />
      <Group title="Up next" tone="todo" tasks={next} />
      <Group title="In review" tone="in_review" tasks={inReview} />
      <Group title="Can't continue yet" tone="backlog" tasks={waiting} />
    </div>
  );
}

/** The tone is a state, whose color the heading gets. */
function Group({ title, tone, tasks }: { title: string; tone: State; tasks: Task[] }) {
  if (!tasks.length) return null;
  return (
    <section aria-label={title} className={tone}>
      <h2>
        {title} <span className="count">{tasks.length}</span>
      </h2>
      <ul className="rows">
        {tasks.map((task) => (
          <TaskRow key={task.key} task={task}>
            <NextStep task={task} />
          </TaskRow>
        ))}
      </ul>
    </section>
  );
}

/** The one button that most likely comes next. */
function NextStep({ task }: { task: Task }) {
  const me = useOutletContext<Me>();
  const action = useAction();
  if (task.assignee?.id !== me.id) {
    return (
      <Link className="button" to={`/tasks/${task.key}`}>
        Review
      </Link>
    );
  }
  const to = task.state === "in_progress" ? "in_review" : "in_progress";
  if (task.state === "in_review" || task.state === "blocked" || (to === "in_progress" && task.openBlockers)) return null;
  return (
    <button
      type="button"
      className="button"
      disabled={action.isPending}
      onClick={() =>
        action.mutate({
          run: () => moveTask(task, to),
          refresh: taskKeys(task.key),
          done: `${task.key} moved to ${STATES[to]}`,
        })
      }
    >
      {to === "in_review" ? "Submit" : "Start"}
    </button>
  );
}

/** Your days, what happened, and what the projects are working towards. */
function RightBar() {
  const me = useOutletContext<Me>();
  const news = useNotifications().data?.notifications.slice(0, 5) ?? [];
  const projects = useProjects().data?.filter((p) => p.status === "active") ?? [];
  return (
    <aside className="right-bar" aria-label="Calendar, news and milestones">
      <DayPlanner me={me} projects={projects} />
      <section>
        <h2>
          Latest <Link to="/inbox">Open the inbox</Link>
        </h2>
        {news.length ? (
          <ul className="news">
            {news.map((n) => (
              <li key={n.id} className={n.read ? undefined : "unread"}>
                {n.actor ? <PersonPhoto person={n.actor} /> : <img src="/icon.svg" alt="" width="32" height="32" />}
                <Link to={`/tasks/${n.taskKey}`}>
                  <span>
                    {n.actor && <strong>{n.actor.name} </strong>}
                    {announce(n)}
                  </span>
                  <small>
                    {n.taskKey}, {when(n.createdAt)}
                  </small>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="quiet">Handoffs, comments and reviews will show up here.</p>
        )}
      </section>
      {projects.slice(0, 4).map((p) => (
        <Milestones key={p.key} project={p.key} name={p.name} />
      ))}
    </aside>
  );
}

function Milestones({ project, name }: { project: string; name: string }) {
  const open = useProject(project).data?.milestones.filter((m) => !m.tasksTotal || m.tasksDone < m.tasksTotal);
  if (!open?.length) return null;
  return (
    <section>
      <h2>{name}</h2>
      <ul className="milestones">
        {open.slice(0, 2).map((m) => (
          <li key={m.id}>
            <Link to={`/projects/${project}/list?milestone=${m.id}`}>{m.name}</Link>
            <Bar value={m.tasksDone} of={m.tasksTotal} label={m.name} />
            <small>
              {m.tasksDone} of {m.tasksTotal} done{m.dueDate && `, ${timeLeft(m.dueDate)}`}
            </small>
          </li>
        ))}
      </ul>
    </section>
  );
}

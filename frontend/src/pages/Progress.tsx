// How a project is doing: milestones, finished tasks, and how many each week.

import { Link, useOutletContext, useParams } from "react-router";

import type { Me, Week } from "../api.ts";
import { ProjectHeader } from "../components/ProjectHeader.tsx";
import { PersonPhoto } from "../components/PersonCard.tsx";
import { Bar, Loading, Problem } from "../components/small.tsx";
import { TaskRow } from "../components/TaskRow.tsx";
import { useMembers, useProject, useTeam } from "../data.ts";
import { accessIn, day, timeLeft } from "../rules.ts";

export function ProjectProgress() {
  const project = useParams().project!;
  const me = useOutletContext<Me>();
  const { manage } = accessIn(me, useMembers(project).data);
  const team = useTeam(project);
  const milestones = useProject(project).data?.milestones ?? [];
  if (team.error && !team.data) return <Problem error={team.error} retry={team.refetch} />;

  return (
    <>
      <ProjectHeader project={project} page="Progress" canCreate={false} />
      {!team.data ? (
        <Loading />
      ) : (
        <div className="page two">
          <section className="panel">
            <h2>Milestones</h2>
            {milestones.length ? (
              <ul className="milestones">
                {milestones.map((m) => (
                  <li key={m.id}>
                    <Link to={`/projects/${project}/list?milestone=${m.id}`}>{m.name}</Link>
                    <Bar value={m.tasksDone} of={m.tasksTotal} label={m.name} />
                    <small>
                      {m.tasksDone} of {m.tasksTotal} done{m.dueDate && `, ${timeLeft(m.dueDate)}`}
                    </small>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="quiet">
                No milestones yet.{" "}
                {manage && <Link to={`/projects/${project}/settings`}>Add one in the project settings</Link>}
              </p>
            )}
          </section>

          <section className="panel">
            <h2>Tasks finished each week</h2>
            <Weeks weeks={team.data.weeks} />
          </section>

          <section className="panel across">
            <h2>Finished in the last two weeks</h2>
            {team.data.finished.length ? (
              <ul className="rows">
                {team.data.finished.map((t) => (
                  <TaskRow key={t.key} task={t}>
                    {t.assignee && <PersonPhoto person={t.assignee} />}
                  </TaskRow>
                ))}
              </ul>
            ) : (
              <p className="quiet">Nothing yet. Tasks appear here when a mentor has approved them.</p>
            )}
          </section>
        </div>
      )}
    </>
  );
}

/** Bars, one for each week. The last one is this week. */
function Weeks({ weeks }: { weeks: Week[] }) {
  const most = Math.max(1, ...weeks.map((w) => w.tasks));
  return (
    <ol className="weeks">
      {weeks.map((week, i) => {
        const now = i === weeks.length - 1;
        return (
          <li key={week.startsOn} className={now ? "now" : undefined}>
            <span className="number">{week.tasks || ""}</span>
            <span className="column-bar" style={{ height: `${(week.tasks / most) * 150}px` }} />
            <small>{now ? "This week" : day(week.startsOn)}</small>
            <span className="sr">: {week.tasks} tasks</span>
          </li>
        );
      })}
    </ol>
  );
}

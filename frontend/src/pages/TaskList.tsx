import { useOutletContext, useParams } from "react-router";

import type { Me } from "../api.ts";
import { Filters, useFilters } from "../components/Filters.tsx";
import { ProjectHeader } from "../components/ProjectHeader.tsx";
import { Loading, Problem } from "../components/small.tsx";
import { TaskTable } from "../components/TaskTable.tsx";
import { useMembers, useTasks } from "../data.ts";
import { accessIn } from "../rules.ts";

export function TaskList() {
  const project = useParams().project!;
  const me = useOutletContext<Me>();
  const tasks = useTasks(project);
  const members = useMembers(project);
  const filters = useFilters(me);
  if (tasks.error && !tasks.data) return <Problem error={tasks.error} retry={tasks.refetch} />;

  const { manage } = accessIn(me, members.data);
  const shown = tasks.data?.filter(filters.matches);
  return (
    <>
      <ProjectHeader project={project} page="Task list" canCreate={manage}>
        <Filters project={project} filters={filters} members={members.data} withState />
      </ProjectHeader>
      {!shown ? (
        <Loading />
      ) : shown.length ? (
        <TaskTable tasks={shown} />
      ) : (
        <div className="empty">
          <p>
            {filters.active
              ? "No task matches these filters."
              : manage
                ? "No tasks yet. Create the first one with New task."
                : "No tasks yet. A mentor will add some."}
          </p>
        </div>
      )}
    </>
  );
}

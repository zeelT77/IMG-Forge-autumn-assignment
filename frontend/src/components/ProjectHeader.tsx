import { type ReactNode, useState } from "react";
import { Link, NavLink } from "react-router";

import { useProjects } from "../data.ts";
import { useShortcuts } from "../shortcuts.ts";
import { NewTaskDialog } from "./NewTaskDialog.tsx";

/** The bar above the board and the list, with room for filters. */
export function ProjectHeader(props: { project: string; page: string; canCreate: boolean; children?: ReactNode }) {
  const { project, page, canCreate } = props;
  const name = useProjects().data?.find((p) => p.key === project)?.name ?? project;
  const [creating, setCreating] = useState(false);

  useShortcuts({ c: canCreate && (() => setCreating(true)) });

  return (
    <header className="bar">
      <h1>
        <Link to={`/projects/${project}/board`}>{name}</Link> / <strong>{page}</strong>
      </h1>
      {(page === "Board" || page === "Task list") && (
        <div className="switch">
          <NavLink to={`/projects/${project}/board`}>Board</NavLink>
          <NavLink to={`/projects/${project}/list`}>List</NavLink>
        </div>
      )}
      {props.children}
      {canCreate && (
        <button type="button" className="button primary push" title="Press C" onClick={() => setCreating(true)}>
          New task
        </button>
      )}
      {creating && <NewTaskDialog project={project} onClose={() => setCreating(false)} />}
    </header>
  );
}

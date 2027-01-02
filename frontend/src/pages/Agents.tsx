// What the AI agents did in this project, and why: every step of every run.

import { Link, useParams } from "react-router";

import type { AgentRun } from "../api.ts";
import { ProjectHeader } from "../components/ProjectHeader.tsx";
import { Loading, Problem } from "../components/small.tsx";
import { useAgentRuns } from "../data.ts";
import { when } from "../rules.ts";

const AGENTS: Record<string, string> = { triage: "Triage", standup: "Standup", nudge: "Nudge" };
const STATES: Record<AgentRun["state"], string> = {
  running: "Working",
  done: "Done",
  skipped: "Nothing to do",
  failed: "Failed",
};
const STEPS: Record<string, string> = {
  GetTask: "Read the task",
  GetProject: "Read the labels of the project",
  ListTasks: "Read the open tasks",
  ListProjectActivity: "Read what happened",
  AddComment: "Wrote a comment",
  ask_model: "Asked the AI",
  say_in_chat: "Wrote into the chat",
};

export function Agents() {
  const project = useParams().project!;
  const runs = useAgentRuns(project);
  if (runs.error && !runs.data) return <Problem error={runs.error} retry={runs.refetch} />;

  return (
    <>
      <ProjectHeader project={project} page="AI agents" canCreate={false} />
      {!runs.data ? (
        <Loading />
      ) : (
        <div className="page agents">
          <p className="quiet">
            The agents make suggestions, and people decide. They can read and comment, but they cannot assign, change or
            approve a task. Open a run to see every step.
          </p>
          {runs.data.length ? (
            runs.data.map((run) => <Run key={run.id} run={run} />)
          ) : (
            <p className="empty">No agent has worked here yet. Triage starts when somebody creates a task.</p>
          )}
        </div>
      )}
    </>
  );
}

function Run({ run }: { run: AgentRun }) {
  return (
    <details className="panel run">
      <summary>
        <strong>{AGENTS[run.agent] ?? run.agent}</strong>
        {run.taskKey && <span>{run.taskKey}</span>}
        <span className="grow">{run.summary}</span>
        <span className={`result ${run.state}`}>{STATES[run.state]}</span>
        <time dateTime={run.startedAt}>{when(run.startedAt)}</time>
      </summary>
      <ol>
        {run.steps.map((step, i) => (
          <li key={i} className={step.failed ? "failed" : undefined}>
            <h3>
              {STEPS[step.name] ?? step.name} <small>{(step.milliseconds / 1000).toFixed(1)} s</small>
            </h3>
            <pre>{step.input}</pre>
            <pre>{step.output}</pre>
          </li>
        ))}
      </ol>
      <p className="quiet">
        {run.taskKey && (
          <>
            <Link to={`/tasks/${run.taskKey}`}>Open {run.taskKey}</Link>.{" "}
          </>
        )}
        Model: {run.model || "not asked"}. Find this run in all logs with <code>{run.correlationId}</code>
      </p>
    </details>
  );
}

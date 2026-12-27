import type { CheckState, PullRequest, Task } from "../api.ts";
import { checksOf } from "../rules.ts";
import { Icon } from "./icons.tsx";

const PULL_REQUEST: Record<PullRequest["state"], string> = {
  draft: "Draft",
  open: "Open",
  merged: "Merged",
  closed: "Closed",
};

const CHECK: Record<CheckState, string> = {
  running: "is running",
  passed: "passed",
  failed: "failed",
  cancelled: "was stopped",
};

const OutsideLink = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <a href={href} target="_blank" rel="noreferrer">
    {children}
  </a>
);

/** Everything that GitHub told us about a task's pull requests. */
export function PullRequests({ task }: { task: Task }) {
  if (!task.pullRequests.length) return null;
  return (
    <section className="pulls" aria-label="Pull requests">
      <h3>{task.pullRequests.length === 1 ? "Pull request" : "Pull requests"}</h3>
      {task.pullRequests.map((pr) => (
        <article key={pr.url}>
          <OutsideLink href={pr.url}>
            <span className="key">#{pr.number}</span> {pr.title}
          </OutsideLink>
          <p>
            <span className={`chip pull-${pr.state}`}>{PULL_REQUEST[pr.state]}</span> by {pr.author}
          </p>
          {pr.checks.map((c) => (
            <p key={c.url} className={`check-${c.state}`}>
              <CheckIcon state={c.state} />
              <OutsideLink href={c.url}>
                {c.name} {CHECK[c.state]}
              </OutsideLink>
            </p>
          ))}
          {!pr.checks.length && (pr.state === "open" || pr.state === "draft") && (
            <p className="quiet">No test results for the newest commit yet.</p>
          )}
        </article>
      ))}
    </section>
  );
}

const CheckIcon = ({ state }: { state: CheckState }) =>
  state === "running" ? (
    <span className="pulse" aria-hidden="true" />
  ) : (
    <Icon name={state === "passed" ? "check" : "cross"} size={18} />
  );

/** The short form for cards and rows: the newest pull request and how its tests went. */
export function PullRequestMark({ task }: { task: Task }) {
  const pr = task.pullRequests[0];
  if (!pr || pr.state === "closed") return null;
  const checks = pr.state === "merged" ? undefined : checksOf(pr);
  const text = pr.state === "merged" ? "merged" : checks ? `checks: ${checks}` : PULL_REQUEST[pr.state].toLowerCase();
  return (
    <span className={`chip mark ${checks ? `check-${checks}` : `pull-${pr.state}`}`} title={`Pull request ${pr.number}, ${text}`}>
      <Icon name={checks === "passed" ? "check" : checks === "failed" ? "cross" : "branch"} size={15} />#{pr.number}
      <span className="sr">, {text}</span>
    </span>
  );
}

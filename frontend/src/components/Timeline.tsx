import type { Activity, State } from "../api.ts";
import { describe, isAiReview, outsider, STATES, when } from "../rules.ts";
import { PersonButton } from "./PersonCard.tsx";
import { StateDot, Text } from "./small.tsx";

/** The state after this line, or gray if the line is about something else. */
function dotFor(a: Activity): State {
  if (a.type === "created") return "backlog";
  if (a.type === "ci_passed") return "done";
  if (a.type === "ci_failed") return "blocked";
  const to = a.data.to ?? "";
  return to in STATES ? (to as State) : "todo";
}

export function Timeline({ activities }: { activities: Activity[] }) {
  return (
    <section aria-label="Timeline">
      <h3>Timeline</h3>
      <ol className="timeline">
        {activities.map((a) => (
          <li key={a.id}>
            <StateDot state={dotFor(a)} />
            <time dateTime={a.createdAt}>{when(a.createdAt)}</time>
            <div>
              {a.actor ? <PersonButton person={a.actor} /> : outsider(a)} {describe(a)}
              {a.data.note &&
                (isAiReview(a) ? (
                  <Text>{a.data.note.replace("## AI review", "").trim()}</Text>
                ) : (
                  <blockquote>{a.data.note}</blockquote>
                ))}
            </div>
            {a.linkUrl && (
              <a href={a.linkUrl} target="_blank" rel="noreferrer">
                Open
              </a>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

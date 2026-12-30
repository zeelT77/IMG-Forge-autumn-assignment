import { type FormEvent, useState } from "react";

import { api, type Comment, type ProjectMember, type Task } from "../api.ts";
import { useChat } from "../chat.ts";
import { useAction } from "../data.ts";
import { drafts } from "../prefs.ts";
import { type Access, mentionedIn, when } from "../rules.ts";
import { Conversation } from "./Conversation.tsx";
import { MentionBox } from "./MentionBox.tsx";
import { PersonButton, PersonPhoto } from "./PersonCard.tsx";
import { sendOnCtrlEnter, Text } from "./small.tsx";

interface Props {
  task: Task;
  comments: Comment[];
  members: ProjectMember[];
  access: Access;
}

export function Comments({ task, comments, members, access }: Props) {
  const action = useAction();
  const [visibility, setVisibility] = useState<Comment["visibility"]>("public");
  const [chatting, setChatting] = useState(false);
  const unread = useChat().rooms?.find((r) => r.kind === "task" && r.key === task.key)?.unread ?? 0;
  // Public and internal texts are kept apart, so one can never be sent as the other.
  const draft = `${task.key}.${visibility}`;
  const [texts, setTexts] = useState<Record<string, string>>({});
  const body = texts[draft] ?? drafts.get(draft);
  const setBody = (text: string) => {
    setTexts((old) => ({ ...old, [draft]: text }));
    drafts.set(draft, text);
  };
  const internal = visibility === "internal";
  const shown = comments.filter((c) => c.visibility === visibility);

  // Only mentors can read internal comments, so only they can be mentioned there.
  const readers = internal ? members.filter((m) => m.roles.includes("mentor")) : members;

  function send(event: FormEvent) {
    event.preventDefault();
    if (!body.trim()) return;
    action.mutate(
      {
        run: () => api.comment(task, body.trim(), visibility, mentionedIn(body, readers)),
        refresh: [["task", task.key]],
      },
      { onSuccess: () => setBody("") },
    );
  }

  const tab = (value: Comment["visibility"], label: string) => (
    <button type="button" aria-pressed={!chatting && visibility === value} onClick={() => (setVisibility(value), setChatting(false))}>
      {label} <span className="count">{comments.filter((c) => c.visibility === value).length}</span>
    </button>
  );

  return (
    <section aria-label="Comments">
      <div className="tabs">
        {tab("public", "Comments")}
        {access.manage && tab("internal", "Internal, mentors only")}
        <button type="button" aria-pressed={chatting} onClick={() => setChatting(true)}>
          Chat{" "}
          {unread > 0 && (
            <span className="bubble-count">
              {unread}
              <span className="sr"> unread</span>
            </span>
          )}
        </button>
      </div>
      {chatting ? (
        <Conversation kind="task" id={task.key} people={members.filter((m) => !m.hasLeft)} />
      ) : (
        <>
          <ol className="comments">
            {shown.map((c) => (
              <li key={c.id}>
                {c.author && <PersonPhoto person={c.author} />}
                <div className="bubble">
                  {c.author && <PersonButton person={c.author} />} <time dateTime={c.createdAt}>{when(c.createdAt)}</time>
                  <Text>{c.body}</Text>
                </div>
              </li>
            ))}
          </ol>
          <form className="stack" onSubmit={send} onKeyDown={sendOnCtrlEnter}>
            <MentionBox
              label={internal ? "Add an internal comment" : "Add a comment"}
              value={body}
              onChange={setBody}
              people={readers}
              help={<>Write @ and a name to mention someone. {internal && "Developers can't see this. "}Ctrl+Enter sends.</>}
            />
            <div className="actions">
              <button type="submit" className="button" disabled={!body.trim() || action.isPending}>
                Comment
              </button>
            </div>
          </form>
        </>
      )}
    </section>
  );
}

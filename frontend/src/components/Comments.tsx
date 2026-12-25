import { type FormEvent, type KeyboardEvent, useRef, useState } from "react";

import { api, type Comment, type ProjectMember, type Task } from "../api.ts";
import { useAction } from "../data.ts";
import { drafts } from "../prefs.ts";
import { type Access, mentionedIn, when } from "../rules.ts";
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
  // Public and internal texts are kept apart, so one can never be sent as the other.
  const draft = `${task.key}.${visibility}`;
  const [texts, setTexts] = useState<Record<string, string>>({});
  const body = texts[draft] ?? drafts.get(draft);
  const setBody = (text: string) => {
    setTexts((old) => ({ ...old, [draft]: text }));
    drafts.set(draft, text);
  };
  const box = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const internal = visibility === "internal";
  const shown = comments.filter((c) => c.visibility === visibility);

  // Only mentors can read internal comments, so only they can be mentioned there.
  const readers = internal ? members.filter((m) => m.roles.includes("mentor")) : members;

  // While someone types "@me", offer the names that start like that.
  const typing = body.slice(0, caret).match(/(^|\s)@(\p{L}*)$/u)?.[2]?.toLowerCase();
  const people = typing === undefined ? [] : readers.filter((m) => m.name.toLowerCase().startsWith(typing)).slice(0, 5);

  function mention(name: string) {
    const start = body.slice(0, caret).lastIndexOf("@");
    const before = `${body.slice(0, start)}@${name} `;
    setBody(before + body.slice(caret));
    setCaret(before.length);
    // After React has shown the new text, put the cursor behind the name.
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(before.length, before.length);
    });
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Tab" && !event.shiftKey && typing && people[0]) {
      event.preventDefault();
      mention(people[0].name);
    }
  }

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
    <button type="button" aria-pressed={visibility === value} onClick={() => setVisibility(value)}>
      {label} <span className="count">{comments.filter((c) => c.visibility === value).length}</span>
    </button>
  );

  return (
    <section aria-label="Comments">
      {access.manage ? (
        <div className="tabs">
          {tab("public", "Comments")}
          {tab("internal", "Internal, mentors only")}
        </div>
      ) : (
        <h3>Comments</h3>
      )}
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
        <label>
          {internal ? "Add an internal comment" : "Add a comment"}
          <textarea
            ref={box}
            rows={3}
            value={body}
            onChange={(event) => {
              setBody(event.target.value);
              setCaret(event.target.selectionStart);
            }}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
          />
          <small>
            Write @ and a name to mention someone. {internal && "Developers can't see this. "}Ctrl+Enter sends.
          </small>
        </label>
        {people.length > 0 && (
          <div className="chips" aria-label="People to mention">
            {people.map((m, i) => (
              <button key={m.id} type="button" className="chip" onClick={() => mention(m.name)}>
                @{m.name} {i === 0 && typing && <kbd>Tab</kbd>}
              </button>
            ))}
          </div>
        )}
        <div className="actions">
          <button type="submit" className="button" disabled={!body.trim() || action.isPending}>
            Comment
          </button>
        </div>
      </form>
    </section>
  );
}

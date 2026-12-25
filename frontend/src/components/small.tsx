// Small pieces that several screens use.

import { type ReactNode, useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";

import type { Label, Person, Priority, State, Task } from "../api.ts";
import { due, initials, PRIORITIES, STATES, toneOf } from "../rules.ts";
import { toast } from "./Toasts.tsx";

export function Avatar({ person, large }: { person: Person; large?: boolean }) {
  // Remembers which address failed, so a new photo gets its own chance.
  const [broken, setBroken] = useState<string | null>(null);
  const photo = person.avatarUrl !== broken && person.avatarUrl;
  return (
    <span className={`avatar ${toneOf(person.id)} ${large ? "large" : ""}`} aria-hidden="true">
      {photo ? (
        // The other website does not need to know which page we are on.
        <img src={photo} alt="" referrerPolicy="no-referrer" onError={() => setBroken(photo)} />
      ) : (
        initials(person.name)
      )}
    </span>
  );
}

export const StateDot = ({ state }: { state: State }) => <span className={`dot ${state}`} aria-hidden="true" />;

export function StateName({ state }: { state: State }) {
  return (
    <span className="state">
      <StateDot state={state} />
      {STATES[state]}
    </span>
  );
}

export const PriorityName = ({ priority }: { priority: Priority }) => (
  <span className={`priority ${priority}`}>{PRIORITIES[priority]}</span>
);

export const LabelChip = ({ label }: { label: Label }) => <span className={`chip label ${label.color}`}>{label.name}</span>;

export function Due({ task }: { task: Pick<Task, "dueDate" | "state"> }) {
  const date = due(task);
  return date && <span className={`chip ${date.tone}`}>{date.text}</span>;
}

/** A line that fills up. The text next to it says the same in words. */
export function Bar({ value, of, label }: { value: number; of: number; label: string }) {
  const percent = of ? Math.min(100, Math.round((value / of) * 100)) : 0;
  return (
    <span className="meter" role="progressbar" aria-label={label} aria-valuenow={value} aria-valuemin={0} aria-valuemax={of}>
      <span style={{ width: `${percent}%` }} />
    </span>
  );
}

export async function copy(text: string, what: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied`);
  } catch {
    toast(`The browser did not allow copying. Here it is: ${text}`, "problem");
  }
}

/** Asks "are you sure?" in place, for things that cannot be taken back. */
export function ConfirmButton(props: { label: string; sure: string; disabled?: boolean; onConfirm: () => void }) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" className="link" disabled={props.disabled} onClick={() => setAsking(true)}>
        {props.label}
      </button>
    );
  }
  return (
    <span className="confirm">
      <button
        type="button"
        className="link danger"
        autoFocus
        onClick={() => {
          setAsking(false);
          props.onConfirm();
        }}
      >
        {props.sure}
      </button>
      <button type="button" className="link" onClick={() => setAsking(false)}>
        Keep
      </button>
    </span>
  );
}

/** react-markdown never runs HTML from the text, so comments cannot inject scripts. */
export function Text({ children }: { children: string }) {
  return (
    <div className="markdown">
      <Markdown components={{ a: (props) => <a href={props.href} target="_blank" rel="noreferrer">{props.children}</a> }}>
        {children}
      </Markdown>
    </div>
  );
}

/** The bar on top of a screen that does not belong to a project. */
export function PageBar({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="bar">
      <h1>
        <strong>{title}</strong>
      </h1>
      {children}
    </header>
  );
}

export function Problem({ error, retry }: { error: Error; retry?: () => void }) {
  return (
    <div className="empty" role="alert">
      <p>{error.message}</p>
      {retry && (
        <button type="button" className="button" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}

/** Gray shapes where the content will be. Quieter than a spinner, and nothing jumps. */
export const Loading = () => (
  <div className="loading" role="status">
    <span className="sr">Loading…</span>
    {Array.from({ length: 5 }, (_, i) => (
      <span key={i} className="bone" />
    ))}
  </div>
);

/** A window on top of the page. The browser keeps the keyboard inside it, and Esc closes it. */
export function Dialog(props: { label: string; className?: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={props.className}
      aria-label={props.label}
      onCancel={props.onClose}
      onMouseDown={(event) => event.target === ref.current && props.onClose()}
    >
      <div className="inside">{props.children}</div>
    </dialog>
  );
}

/** Ctrl+Enter sends the form, also from a text box with several lines. */
export function sendOnCtrlEnter(event: React.KeyboardEvent<HTMLElement>) {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    event.currentTarget.closest("form")?.requestSubmit();
  }
}

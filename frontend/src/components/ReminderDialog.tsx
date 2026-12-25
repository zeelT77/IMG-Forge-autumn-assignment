import { type FormEvent, useState } from "react";

import { api, type Reminder } from "../api.ts";
import { useAction } from "../data.ts";
import { addDays, clock, dayOf, momentAt, today } from "../rules.ts";
import { ConfirmButton, Dialog, sendOnCtrlEnter } from "./small.tsx";

interface Props {
  /** The one to change. Without it, this makes a new one. */
  reminder?: Reminder;
  /** The day that a new one starts with. */
  day?: string;
  onClose: () => void;
}

/** The next full hour for today, and the morning for every other day. */
function suggestion(day = today()): { day: string; time: string } {
  if (day > today()) return { day, time: "09:00" };
  const next = new Date(Date.now() + 3_600_000);
  next.setMinutes(0);
  return { day: dayOf(next.toISOString()), time: clock(next.toISOString()) };
}

export function ReminderDialog({ reminder, day, onClose }: Props) {
  const action = useAction();
  const [text, setText] = useState(reminder?.text ?? "");
  const [at, setAt] = useState(() =>
    reminder ? { day: dayOf(reminder.remindAt), time: clock(reminder.remindAt) } : suggestion(day),
  );
  const [problem, setProblem] = useState("");
  const refresh = [["reminders"]];

  function save(event: FormEvent) {
    event.preventDefault();
    const remindAt = momentAt(at.day, at.time);
    const sameTime = reminder && at.day === dayOf(reminder.remindAt) && at.time === clock(reminder.remindAt);
    if (!sameTime && Date.parse(remindAt) <= Date.now()) {
      setProblem("This time is already over. Choose a later one.");
      return;
    }
    action.mutate(
      {
        // The time is sent only if it changed, so that a note can still be fixed after its time.
        run: () =>
          reminder
            ? api.updateReminder(reminder.id, { text, remindAt: sameTime ? undefined : remindAt })
            : api.createReminder(text, remindAt),
        refresh,
        done: reminder ? "Reminder saved" : "Reminder added",
      },
      { onSuccess: onClose },
    );
  }

  const quick = (label: string, next: { day: string; time: string }) => (
    <button type="button" className="chip" onClick={() => setAt(next)}>
      {label}
    </button>
  );
  const title = reminder ? "Change reminder" : "New reminder";
  return (
    <Dialog label={title} className="small-dialog" onClose={onClose}>
      <form className="stack" onSubmit={save} onKeyDown={sendOnCtrlEnter}>
        <h2>{title}</h2>
        <label>
          Remind me to
          <input
            value={text}
            required
            autoFocus
            maxLength={200}
            autoComplete="off"
            placeholder="Ask Ravi about the demo"
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <div className="row">
          <label>
            Day
            <input
              type="date"
              required
              value={at.day}
              onChange={(event) => setAt({ ...at, day: event.target.value })}
            />
          </label>
          <label>
            Time
            <input type="time" required value={at.time} onChange={(event) => setAt({ ...at, time: event.target.value })} />
          </label>
        </div>
        <div className="chips">
          {quick("Next hour", suggestion())}
          {quick("Tomorrow morning", { day: addDays(today(), 1), time: "09:00" })}
          {quick("In a week", { day: addDays(today(), 7), time: "09:00" })}
        </div>
        <AlsoOutside />
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
        <div className="actions">
          {reminder && (
            <span className="first">
              <ConfirmButton
                label="Delete"
                sure="Yes, delete it"
                onConfirm={() =>
                  action.mutate(
                    { run: () => api.deleteReminder(reminder.id), refresh, done: "Reminder deleted" },
                    { onSuccess: onClose },
                  )
                }
              />
            </span>
          )}
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={action.isPending}>
            {reminder ? "Save" : "Add reminder"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** The browser may show a message over other windows, but only if you allow it. */
function AlsoOutside() {
  const [allowed, setAllowed] = useState(() => ("Notification" in window ? Notification.permission : "denied"));
  if (allowed === "granted") return <small>You also see it while you are in another window, if Forge is open.</small>;
  if (allowed === "denied") return <small>You see it on any page of Forge, as soon as Forge is open.</small>;
  return (
    <small>
      You see it on any page of Forge.{" "}
      <button type="button" className="link" onClick={() => Notification.requestPermission().then(setAllowed)}>
        Also show it while I'm in another window
      </button>
    </small>
  );
}

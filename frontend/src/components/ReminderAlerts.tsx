// Reminders whose time has come. They stay on every page until you decide.

import { useEffect, useRef, useState } from "react";

import { api, type Reminder } from "../api.ts";
import { useAction, useReminderDone, useReminders } from "../data.ts";
import { when } from "../rules.ts";
import { Icon } from "./icons.tsx";

const HOUR = 3_600_000;

export function ReminderAlerts() {
  const reminders = useReminders().data ?? [];
  const [now, setNow] = useState(Date.now);
  const [hidden, setHidden] = useState<string[]>([]);
  const action = useAction();
  const finish = useReminderDone();
  // A short interval and not one long timer: timers stand still while a laptop sleeps.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(timer);
  }, []);

  // The time is part of the name, so "in one hour" brings a hidden one back.
  const name = (r: Reminder) => `${r.id} ${r.remindAt}`;
  const due = reminders.filter((r) => Date.parse(r.remindAt) <= now);
  useOutside(due, name);
  const shown = due.filter((r) => !hidden.includes(name(r))).slice(0, 3);
  if (!shown.length) return null;

  return (
    <div className="alerts" role="alert">
      {shown.map((r) => (
        <section key={name(r)} className="reminder-alert" aria-label="Reminder">
          <Icon name="alarm" size={26} />
          <div>
            <strong>{r.text}</strong>
            <small>{when(r.remindAt)}</small>
            <div className="actions">
              <button type="button" className="button primary" onClick={() => finish(r)}>
                Done
              </button>
              <button
                type="button"
                className="button"
                disabled={action.isPending}
                onClick={() =>
                  action.mutate({
                    run: () => api.updateReminder(r.id, { remindAt: new Date(Date.now() + HOUR).toISOString() }),
                    refresh: [["reminders"]],
                    done: "You'll see it again in one hour",
                  })
                }
              >
                In one hour
              </button>
            </div>
          </div>
          <button type="button" className="close" aria-label="Hide" onClick={() => setHidden([...hidden, name(r)])}>
            ×
          </button>
        </section>
      ))}
    </div>
  );
}

/** Shows new ones over other windows too, if the person allowed it and cannot see Forge now. */
function useOutside(due: Reminder[], name: (r: Reminder) => string): void {
  const told = useRef(new Set<string>());
  useEffect(() => {
    for (const reminder of due) {
      if (told.current.has(name(reminder))) continue;
      told.current.add(name(reminder));
      if (!document.hidden || !("Notification" in window) || Notification.permission !== "granted") continue;
      try {
        // With the same tag, two open tabs still show only one message.
        const message = new Notification("Reminder", { body: reminder.text, tag: reminder.id, icon: "/icon.svg" });
        message.onclick = () => {
          window.focus();
          message.close();
        };
      } catch {
        // Phones allow this only for installed apps. The message inside Forge is enough.
      }
    }
  });
}

import { useEffect, useState } from "react";

import { Tick } from "./Tick.tsx";

interface Toast {
  id: number;
  text: string;
  kind: "done" | "problem";
  undo?: () => void;
  leaving?: boolean;
}

let nextId = 1;
let show: (toast: Toast) => void = () => {};

/** Shows a short message in the corner. Works from anywhere. */
export function toast(text: string, kind: Toast["kind"] = "done", undo?: () => void): void {
  show({ id: nextId++, text, kind, undo });
}

export function Toasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const remove = (id: number) => {
    setToasts((all) => all.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
    setTimeout(() => setToasts((all) => all.filter((t) => t.id !== id)), 200); // as long as "leave" in styles.css
  };

  useEffect(() => {
    show = (toast) => {
      setToasts((all) => [...all.slice(-2), toast]);
      // Problems stay longer, because there is more to read. So does Undo.
      setTimeout(() => remove(toast.id), toast.kind === "problem" ? 8000 : toast.undo ? 6000 : 3500);
    };
    return () => {
      show = () => {};
    };
  }, []);

  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind} ${t.leaving ? "leaving" : ""}`}>
          {t.kind === "done" && <Tick />}
          <span>{t.text}</span>
          {t.undo && (
            <button
              type="button"
              className="undo"
              onClick={() => {
                remove(t.id);
                t.undo?.();
              }}
            >
              Undo
            </button>
          )}
          <button type="button" aria-label="Dismiss" onClick={() => remove(t.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

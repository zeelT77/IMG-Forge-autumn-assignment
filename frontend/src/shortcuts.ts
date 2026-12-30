// Keyboard shortcuts. A shortcut is one key ("c") or two in a row ("g t").

import { useEffect, useRef } from "react";

/** Shown in the help window. */
export const SHORTCUTS: [group: string, items: [keys: string, what: string][]][] = [
  [
    "Anywhere",
    [
      ["Ctrl K", "Search, or do something"],
      ["g t", "Go to Today"],
      ["g i", "Go to the inbox"],
      ["g c", "Go to the chat"],
      ["g b", "Go to the board"],
      ["g l", "Go to the task list"],
      ["r", "New reminder"],
      ["j / k", "Next or previous task"],
      ["Enter", "Open the task"],
      ["?", "Show this list"],
    ],
  ],
  [
    "Board, list and calendar",
    [
      ["c", "New task (mentors)"],
      ["m", "Show only my tasks"],
      ["Space", "Pick up a card, move it with the arrows, Space to drop it"],
    ],
  ],
  [
    "Task",
    [
      ["y", "Copy the branch name"],
      ["e", "Edit (mentors)"],
      ["Ctrl Enter", "Send"],
    ],
  ],
];

type Actions = Record<string, (() => void) | undefined | false>;

const registered = new Set<{ current: Actions }>();
const PAUSE = 1000; // how long the second key may take

let first = "";
let firstAt = 0;

/** Someone who is typing, or who has a window open, does not want shortcuts. */
function isBusy(event: KeyboardEvent): boolean {
  const target = event.target instanceof Element ? event.target : null;
  return !!target?.closest("input, textarea, select") || !!document.querySelector("dialog[open]");
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented || isBusy(event)) return;
  const keys = first && Date.now() - firstAt < PAUSE ? `${first} ${event.key}` : event.key;
  first = "";
  // The screen that opened last wins.
  for (const actions of [...registered].reverse()) {
    const action = actions.current[keys];
    if (action) {
      event.preventDefault();
      action();
      return;
    }
  }
  if (keys === "g") {
    first = "g";
    firstAt = Date.now();
  }
}

/** Makes shortcuts work for as long as the component is on the screen. */
export function useShortcuts(actions: Actions): void {
  const latest = useRef(actions);
  latest.current = actions;
  useEffect(() => {
    if (!registered.size) window.addEventListener("keydown", onKeyDown);
    registered.add(latest);
    return () => {
      registered.delete(latest);
      if (!registered.size) window.removeEventListener("keydown", onKeyDown);
    };
  }, []);
}

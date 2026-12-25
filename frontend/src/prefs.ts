// Choices that belong to this browser: its colors and unfinished texts.

import { useEffect, useSyncExternalStore } from "react";

// Storage can be switched off or full. Then we simply forget, and nothing breaks.
function read(key: string): string | null {
  try {
    return localStorage.getItem(`forge.${key}`);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(`forge.${key}`, value);
    else localStorage.removeItem(`forge.${key}`);
  } catch {
    // nothing to do
  }
}

// ---- How Forge looks ----

export type Theme = "system" | "light" | "dark";
/** The color of buttons and links. Each one has its own values in styles.css. */
export type Accent = "teal" | "blue" | "purple" | "orange";

interface Look {
  theme: Theme;
  accent: Accent;
}

let look: Look = { theme: (read("theme") ?? "system") as Theme, accent: (read("accent") ?? "teal") as Accent };
const listeners = new Set<() => void>();
const systemIsDark = () => window.matchMedia?.("(prefers-color-scheme: dark)");

export function applyLook(): void {
  const dark = look.theme === "dark" || (look.theme === "system" && systemIsDark()?.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.dataset.accent = look.accent;
}

export function setLook(changes: Partial<Look>): void {
  look = { ...look, ...changes };
  write("theme", look.theme);
  write("accent", look.accent);
  applyLook();
  for (const listener of listeners) listener();
}

export function useLook(): Look {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => look,
  );
}

/** Follows the computer when it changes between day and night. */
export function useSystemTheme(): void {
  useEffect(() => {
    const query = systemIsDark();
    query?.addEventListener("change", applyLook);
    return () => query?.removeEventListener("change", applyLook);
  }, []);
}

// ---- Drafts ----

/** Keeps a half-written text, so closing the tab does not lose it. */
export const drafts = {
  get: (name: string) => read(`draft.${name}`) ?? "",
  set: (name: string, text: string) => write(`draft.${name}`, text),
  /** For logging out: the next person must not see them. */
  clear(): void {
    try {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith("forge.draft.")) localStorage.removeItem(key);
      }
    } catch {
      // nothing to do
    }
  },
};

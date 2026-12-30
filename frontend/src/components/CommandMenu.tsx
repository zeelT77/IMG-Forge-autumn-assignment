import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";

import { api, type Me } from "../api.ts";
import { taskKeys, useAction, useProjects, useTask } from "../data.ts";
import { setLook } from "../prefs.ts";
import { branchName, isOpen } from "../rules.ts";
import { copy, Dialog, StateDot } from "./small.tsx";

interface Command {
  title: string;
  hint?: string;
  run: () => void;
}

interface Props {
  me: Me;
  onClose: () => void;
  onHelp: () => void;
  onReminder: () => void;
}

/** Ctrl+K: type a few letters of a task, a page or an action, and press Enter. */
export function CommandMenu({ me, onClose, onHelp, onReminder }: Props) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const projects = useProjects();
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState(0);
  const here = pathname.match(/^\/tasks\/([^/]+)$/)?.[1]?.toUpperCase();
  const taskCommands = useTaskCommands(me, here);

  // Wait until the person stops typing for a moment before asking the server.
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim()), 150);
    return () => clearTimeout(timer);
  }, [text]);

  const found = useQuery({
    queryKey: ["search", query],
    queryFn: () => api.search(query),
    enabled: query !== "",
    placeholderData: keepPreviousData,
  });

  const go = (title: string, to: string, hint?: string): Command => ({ title, hint, run: () => navigate(to) });
  const commands: Command[] = [
    ...taskCommands,
    { title: "New reminder", hint: "r", run: onReminder },
    go("Today", "/", "g t"),
    go("Inbox", "/inbox", "g i"),
    go("Chat", "/chat", "g c"),
    ...(projects.data ?? []).map((p) => go(p.name, `/projects/${p.key}/board`, p.key)),
    go("Your profile", "/settings/profile"),
    go("Appearance", "/settings/appearance", "theme and color"),
    go("Access tokens", "/settings/tokens"),
    go("Password", "/settings/password"),
    ...(me.isAdmin ? [go("People", "/people")] : []),
    { title: "Use the dark theme", run: () => setLook({ theme: "dark" }) },
    { title: "Use the light theme", run: () => setLook({ theme: "light" }) },
    { title: "Keyboard shortcuts", hint: "?", run: onHelp },
  ];

  const wanted = text.trim().toLowerCase();
  const shown = commands.filter((c) => `${c.title} ${c.hint ?? ""}`.toLowerCase().includes(wanted));
  const tasks = wanted ? (found.data ?? []) : [];
  const results = [...shown.map((c) => c.run), ...tasks.map((t) => () => navigate(`/tasks/${t.key}`))];
  const current = Math.min(chosen, results.length - 1);

  function choose(index: number) {
    const run = results[index];
    if (!run) return;
    onClose();
    run();
  }

  function onKeyDown(event: KeyboardEvent) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step && results.length) {
      event.preventDefault();
      const next = (current + step + results.length) % results.length;
      setChosen(next);
      document.getElementById(`result-${next}`)?.scrollIntoView?.({ block: "nearest" });
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(current);
    }
  }

  const option = (index: number) => ({
    id: `result-${index}`,
    role: "option",
    "aria-selected": index === current,
    onMouseMove: () => setChosen(index),
    onClick: () => choose(index),
  });

  return (
    <Dialog label="Search or do something" className="menu-dialog" onClose={onClose}>
      <input
        autoFocus
        role="combobox"
        aria-expanded="true"
        aria-controls="results"
        aria-activedescendant={results.length ? `result-${current}` : undefined}
        aria-label="Search tasks, pages and actions"
        placeholder="Search tasks, pages and actions"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setChosen(0);
        }}
        onKeyDown={onKeyDown}
      />
      <ul id="results" role="listbox" aria-label="Results">
        {shown.map((c, i) => (
          <li key={c.title} {...option(i)}>
            {c.title} {c.hint && <span className="hint">{c.hint}</span>}
          </li>
        ))}
        {tasks.map((t, i) => (
          <li key={t.key} {...option(shown.length + i)}>
            <StateDot state={t.state} />
            <span className="key">{t.key}</span> {t.title}
          </li>
        ))}
      </ul>
      {wanted && !results.length && !found.isFetching && query === text.trim() && (
        <p className="nothing">{found.error ? found.error.message : `Nothing matches “${text.trim()}”.`}</p>
      )}
    </Dialog>
  );
}

/** What you can do with the task that is on the screen. */
function useTaskCommands(me: Me, key: string | undefined): Command[] {
  const task = useTask(key).data?.task;
  const action = useAction();
  if (!task) return [];
  const mine = task.assignee?.id === me.id;
  return [
    ...(mine && isOpen(task) && task.state !== "in_review"
      ? [
          {
            title: `Submit ${task.key} for review`,
            run: () =>
              action.mutate({ run: () => api.submit(task), refresh: taskKeys(task.key), done: "Submitted for review" }),
          },
        ]
      : []),
    { title: "Copy the branch name", hint: "y", run: () => void copy(branchName(task), "Branch name") },
    { title: "Copy a link to this task", run: () => void copy(location.href, "Link") },
  ];
}

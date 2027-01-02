import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate, useParams } from "react-router";

import { api, type Me } from "../api.ts";
import { chat, useUnreadChats } from "../chat.ts";
import { forgetEverything, projectOf, useMembers, useNotifications, useProjects } from "../data.ts";
import { drafts, useSystemTheme } from "../prefs.ts";
import { accessIn, toneOf } from "../rules.ts";
import { useShortcuts } from "../shortcuts.ts";
import { CommandMenu } from "./CommandMenu.tsx";
import { NewProjectDialog } from "./NewProjectDialog.tsx";
import { PersonCard } from "./PersonCard.tsx";
import { ReminderAlerts } from "./ReminderAlerts.tsx";
import { ReminderDialog } from "./ReminderDialog.tsx";
import { ShortcutsDialog } from "./ShortcutsDialog.tsx";
import { toast } from "./Toasts.tsx";
import { TopBar } from "./TopBar.tsx";

/** The bar on top and the sidebar, with the current screen next to them. */
export function Shell({ me }: { me: Me }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const projects = useProjects();
  const unread = useNotifications().data?.unread ?? 0;
  const chats = useUnreadChats();
  const params = useParams();
  const { pathname } = useLocation();
  const [open, setOpen] = useState<"commands" | "help" | "project" | "reminder" | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const current = params.project ?? (params.task && projectOf(params.task));
  const project = current ?? projects.data?.[0]?.key;
  const active = projects.data?.filter((p) => p.status === "active") ?? [];
  const archived = projects.data?.filter((p) => p.status === "archived") ?? [];

  useSystemTheme();
  useEffect(() => setMenuOpen(false), [pathname]);
  useEffect(() => {
    const waiting = unread + chats;
    document.title = waiting ? `(${waiting}) IMG Forge` : "IMG Forge";
  }, [unread, chats]);
  // Chat is connected as long as you are logged in, so messages arrive on every screen.
  useEffect(() => {
    chat.start(me.id, () => void client.invalidateQueries({ queryKey: ["me"] }));
    return () => chat.stop();
  }, [me.id, client]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((now) => now ?? "commands");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  useShortcuts({
    "?": () => setOpen("help"),
    r: () => setOpen("reminder"),
    "g t": () => navigate("/"),
    "g i": () => navigate("/inbox"),
    "g c": () => navigate("/chat"),
    "g b": project ? () => navigate(`/projects/${project}/board`) : undefined,
    "g l": project ? () => navigate(`/projects/${project}/list`) : undefined,
    j: () => moveFocus(1),
    k: () => moveFocus(-1),
  });

  async function logout() {
    try {
      await api.logout();
      client.setQueryData(["me"], null);
      forgetEverything(client);
      drafts.clear();
    } catch (error) {
      toast((error as Error).message, "problem");
    }
  }

  return (
    <div className="shell">
      <TopBar
        me={me}
        sidebarOpen={menuOpen}
        onSidebar={() => setMenuOpen(!menuOpen)}
        onSearch={() => setOpen("commands")}
        onHelp={() => setOpen("help")}
        onLogout={logout}
      />
      <aside className={menuOpen ? "sidebar open" : "sidebar"}>
        <nav aria-label="Main">
          <NavLink to="/" end>
            Today
          </NavLink>
          <NavLink to="/chat">
            Chat{" "}
            {chats > 0 && (
              <span className="bubble-count loud">
                {chats > 99 ? "99+" : chats}
                <span className="sr"> unread</span>
              </span>
            )}
          </NavLink>
          {me.isAdmin && <NavLink to="/people">People</NavLink>}
          <h2>
            Projects
            {me.isAdmin && (
              <button type="button" className="link" onClick={() => setOpen("project")}>
                New
              </button>
            )}
          </h2>
          {[...active, ...archived].map((p) => (
            <div key={p.key} className="folder">
              <NavLink to={`/projects/${p.key}/board`} className={p.key === current ? "project current" : "project"}>
                <i className={`swatch ${toneOf(p.key)}`} />
                <span className="name">{p.name}</span> <span className="count">{p.status === "archived" ? "Archived" : p.key}</span>
              </NavLink>
              {p.key === current && <Folder me={me} project={p.key} />}
            </div>
          ))}
          {projects.data?.length === 0 && (
            <p className="note">
              {me.isAdmin
                ? "No projects yet. Create the first one."
                : "You are not in a project yet. An admin can add you."}
            </p>
          )}
          {projects.error && <p className="note">{projects.error.message}</p>}
        </nav>
      </aside>
      <main>
        {/* A new key for each address, so every screen comes in softly. Inside the
            settings only the section changes, and in the chat only the room. */}
        <div key={/^\/(settings|chat)\b/.exec(pathname)?.[1] ?? pathname} className="screen">
          <Outlet context={me} />
        </div>
      </main>
      <PersonCard />
      <ReminderAlerts />
      {open === "commands" && <CommandMenu me={me} onClose={() => setOpen(null)} onHelp={() => setOpen("help")} onReminder={() => setOpen("reminder")} />}
      {open === "help" && <ShortcutsDialog onClose={() => setOpen(null)} />}
      {open === "reminder" && <ReminderDialog onClose={() => setOpen(null)} />}
      {open === "project" && <NewProjectDialog me={me} onClose={() => setOpen(null)} />}
    </div>
  );
}

function Folder({ me, project }: { me: Me; project: string }) {
  const { manage } = accessIn(me, useMembers(project).data);
  return (
    <div className="inner">
      <NavLink to={`/projects/${project}/board`}>Board</NavLink>
      <NavLink to={`/projects/${project}/list`}>Task list</NavLink>
      <NavLink to={`/projects/${project}/members`}>Members</NavLink>
      <NavLink to={`/projects/${project}/progress`}>Progress</NavLink>
      {manage && <NavLink to={`/projects/${project}/agents`}>AI agents</NavLink>}
      {manage && <NavLink to={`/projects/${project}/settings`}>Project settings</NavLink>}
    </div>
  );
}

/** J and K walk through the tasks on any screen. */
function moveFocus(step: 1 | -1): void {
  const rows = [...document.querySelectorAll<HTMLElement>("main [data-task]")];
  const now = rows.indexOf(document.activeElement as HTMLElement);
  const next = now < 0 ? (step > 0 ? 0 : rows.length - 1) : now + step;
  rows[next]?.focus();
  rows[next]?.scrollIntoView?.({ block: "nearest" });
}

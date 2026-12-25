import { type FocusEvent, type KeyboardEvent, useRef, useState } from "react";
import { Link, NavLink } from "react-router";

import type { Me } from "../api.ts";
import { useNotifications } from "../data.ts";
import { Icon, type IconName } from "./icons.tsx";
import { Avatar } from "./small.tsx";

interface Props {
  me: Me;
  sidebarOpen: boolean;
  onSidebar: () => void;
  onSearch: () => void;
  onHelp: () => void;
  onLogout: () => void;
}

/** What you need on every screen: search, the inbox and yourself. */
export function TopBar({ me, sidebarOpen, onSidebar, onSearch, onHelp, onLogout }: Props) {
  const unread = useNotifications().data?.unread ?? 0;
  return (
    <header className="topbar">
      <button
        type="button"
        className="round only-narrow"
        aria-label="Menu"
        aria-expanded={sidebarOpen}
        onClick={onSidebar}
      >
        <Icon name="menu" />
      </button>
      <Link to="/" className="brand">
        <img src="/icon.svg" alt="" width="34" height="34" />
        <span>IMG Forge</span>
      </Link>
      <button type="button" className="search" onClick={onSearch}>
        <Icon name="search" size={20} />
        <span>Search or jump to…</span>
        <kbd>Ctrl K</kbd>
      </button>
      <NavLink to="/inbox" className="round" aria-label={unread ? `Inbox, ${unread} unread` : "Inbox"} title="Inbox">
        <Icon name="bell" />
        {unread > 0 && (
          <span key={unread} className="bubble-count pop" aria-hidden="true">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </NavLink>
      <UserMenu me={me} onHelp={onHelp} onLogout={onLogout} />
    </header>
  );
}

const LINKS: [to: string, icon: IconName, name: string][] = [
  ["/settings/profile", "person", "Your profile"],
  ["/settings/appearance", "sun", "Appearance"],
  ["/settings/tokens", "key", "Access tokens"],
  ["/settings/password", "lock", "Password"],
];

function UserMenu({ me, onHelp, onLogout }: { me: Me; onHelp: () => void; onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const person = { id: me.id, name: me.name ?? "You", avatarUrl: me.avatarUrl };

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape" && open) {
      setOpen(false);
      button.current?.focus();
    }
  }
  // Closes when the focus goes somewhere else. A click elsewhere does that too.
  function onBlur(event: FocusEvent<HTMLElement>) {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }
  const then = (run: () => void) => () => {
    setOpen(false);
    run();
  };

  return (
    <div className="user" tabIndex={-1} onKeyDown={onKeyDown} onBlur={onBlur}>
      <button
        ref={button}
        type="button"
        className="user-button"
        aria-label={`Your menu, ${person.name}`}
        aria-expanded={open}
        // Safari does not focus a clicked button, and then onBlur would not work.
        onClick={(event) => {
          event.currentTarget.focus();
          setOpen(!open);
        }}
      >
        <Avatar person={person} />
        <Icon name="down" size={18} />
      </button>
      {open && (
        <div className="user-menu">
          <div className="user-head">
            <Avatar person={person} large />
            <div>
              <strong>{person.name}</strong>
              <small>{me.isAdmin ? "Admin" : "Member of IMG"}</small>
            </div>
          </div>
          <ul>
            {LINKS.map(([to, icon, name]) => (
              <li key={to}>
                <Link to={to} onClick={() => setOpen(false)}>
                  <Icon name={icon} /> {name}
                </Link>
              </li>
            ))}
          </ul>
          <ul>
            <li>
              <button type="button" onClick={then(onHelp)}>
                <Icon name="keyboard" /> Keyboard shortcuts <kbd>?</kbd>
              </button>
            </li>
            <li>
              <button type="button" onClick={then(onLogout)}>
                <Icon name="leave" /> Log out
              </button>
            </li>
          </ul>
        </div>
      )}
    </div>
  );
}

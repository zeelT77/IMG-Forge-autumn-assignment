// The small card about a person. It opens when you point at a photo or a name,
// or press a name.

import { type ReactNode, useEffect, useRef, useSyncExternalStore } from "react";
import { Link, useLocation } from "react-router";

import type { Person } from "../api.ts";
import { useChat } from "../chat.ts";
import { useMe, usePerson } from "../data.ts";
import { roleNames } from "../rules.ts";
import { Avatar } from "./small.tsx";

interface Card {
  person: Person;
  /** What it belongs to. The card opens next to it. */
  opener: HTMLElement;
  /** Opened with a click or the keyboard. Then it stays until you leave it. */
  pressed: boolean;
}

let card: Card | null = null;
/** Where the opener was then. After scrolling, the card would hang in the wrong place. */
let top = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function set(next: Card | null): void {
  clearTimeout(timer);
  card = next;
  top = next?.opener.getBoundingClientRect().top ?? 0;
  for (const listener of listeners) listener();
}

// The waiting keeps cards from popping up while the mouse only passes by, and
// leaves time to move the mouse into the card.
function soon(next: Card | null, wait: number): void {
  clearTimeout(timer);
  timer = setTimeout(() => set(next), wait);
}
const closeSoon = () => (card?.pressed ? clearTimeout(timer) : soon(null, 200));

const pointing = (person: Person) => ({
  onPointerEnter(event: React.PointerEvent<HTMLElement>) {
    if (event.pointerType !== "mouse" || event.buttons || card?.pressed) return; // a held button is a drag
    if (card?.opener === event.currentTarget) clearTimeout(timer);
    else soon({ person, opener: event.currentTarget, pressed: false }, 400);
  },
  onPointerLeave: closeSoon,
});

/** A photo that shows the card. For places where the name is also written nearby. */
export const PersonPhoto = ({ person }: { person: Person }) => (
  <span className="has-card" {...pointing(person)}>
    <Avatar person={person} />
  </span>
);

/** A name that shows the card. Unlike the photo, it also works with the keyboard and on a phone. */
export const PersonButton = ({ person, children }: { person: Person; children?: ReactNode }) => (
  <button
    type="button"
    className="person has-card"
    aria-haspopup="dialog"
    {...pointing(person)}
    onClick={(event) => set({ person, opener: event.currentTarget, pressed: true })}
  >
    {children ?? person.name}
  </button>
);

export function PersonName({ person }: { person: Person }) {
  return (
    <span className="person">
      <PersonButton person={person}>
        <Avatar person={person} />
        {person.name || "Unknown member"}
      </PersonButton>
      {person.hasLeft && <span className="chip late">Has left</span>}
    </span>
  );
}

/** Shows the card that is open now. One place for the whole app, so there is never a second card. */
export function PersonCard() {
  const open = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => card,
  );
  const { pathname } = useLocation();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) set(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !card) return;
      if (card.pressed) card.opener.focus();
      set(null);
    };
    const close = () => set(null);
    const onScroll = () => {
      if (card && card.opener.getBoundingClientRect().top !== top) close();
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onScroll, true); // true: also when only a part of the page scrolls
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", close);
      close();
    };
  }, []);
  useEffect(() => set(null), [pathname]);
  useEffect(() => {
    if (open?.pressed) ref.current?.focus({ preventScroll: true });
  }, [open]);

  if (!open) return null;
  return (
    <div
      key={open.person.id}
      ref={ref}
      className="person-card"
      role="dialog"
      aria-label={open.person.name}
      tabIndex={-1}
      style={placeNextTo(open.opener)}
      onPointerEnter={() => clearTimeout(timer)}
      onPointerLeave={closeSoon}
      onBlur={(event) => event.currentTarget.contains(event.relatedTarget) || set(null)}
    >
      <About person={open.person} />
    </div>
  );
}

const WIDTH = 340; // as in styles.css
const HEIGHT = 300; // roughly. Only decides whether the card goes below or above.

function placeNextTo(opener: HTMLElement): React.CSSProperties {
  const { left, bottom } = opener.getBoundingClientRect();
  const x = Math.max(10, Math.min(left - 12, window.innerWidth - WIDTH - 10));
  const below = bottom + HEIGHT < window.innerHeight || top < HEIGHT;
  return below ? { left: x, top: bottom + 8 } : { left: x, bottom: window.innerHeight - top + 8 };
}

function About({ person }: { person: Person }) {
  const me = useMe().data;
  const { data, error } = usePerson(person.id);
  const now = data?.person ?? person; // the name and photo are known before the rest arrives
  const isMe = me?.id === person.id;
  const online = useChat().online.includes(person.id);
  return (
    <>
      <div className="card-head">
        <Avatar large person={now} />
        <div>
          <strong>{now.name || "Unknown member"}</strong>
          {data?.person.isAdmin && <small>Admin of IMG Forge</small>}
          {now.hasLeft && <small>Has left</small>}
          {online && !isMe && <small>Online now</small>}
          {data?.person.githubUsername && <GitHubLink name={data.person.githubUsername} />}
        </div>
      </div>
      {data?.person.bio && <p>{data.person.bio}</p>}
      {data ? (
        <ul>
          {data.projects.map((p) => (
            <li key={p.key}>
              <Link to={`/projects/${p.key}/board`}>{p.name}</Link>
              <span className="quiet">{roleNames(p.roles)}</span>
            </li>
          ))}
          {!data.projects.length && (
            <li className="quiet">{isMe ? "You are not in a project yet." : "You have no projects together."}</li>
          )}
        </ul>
      ) : (
        <p className="quiet">{error ? error.message : "Loading…"}</p>
      )}
      {isMe && <Link to="/settings/profile">Edit your profile</Link>}
      {!isMe && !now.hasLeft && <Link to={`/chat/direct/${person.id}`}>Write a message</Link>}
    </>
  );
}

export const GitHubLink = ({ name }: { name: string }) => (
  <a href={`https://github.com/${encodeURIComponent(name)}`} target="_blank" rel="noreferrer">
    {name} on GitHub
  </a>
);

import { useState } from "react";
import { Link, NavLink, useNavigate, useOutletContext, useParams } from "react-router";

import type { Me, Person } from "../api.ts";
import { type Room, type RoomKind, useChat } from "../chat.ts";
import { Conversation } from "../components/Conversation.tsx";
import { Icon } from "../components/icons.tsx";
import { PersonName } from "../components/PersonCard.tsx";
import { Avatar, Dialog, Loading, PageBar } from "../components/small.tsx";
import { projectOf, useDirectory, useMembers, useProjects } from "../data.ts";
import { toneOf, when } from "../rules.ts";

/** All rooms on the left, the open one on the right. */
export function Chat() {
  const { kind, key } = useParams();
  const { rooms, complete, connected } = useChat();
  const [choosing, setChoosing] = useState(false);
  const of = (wanted: RoomKind) => rooms?.filter((r) => r.kind === wanted) ?? [];
  const isKind = kind === "project" || kind === "task" || kind === "direct";

  return (
    <>
      <PageBar title="Chat">
        <button type="button" className="button primary push" onClick={() => setChoosing(true)}>
          New message
        </button>
      </PageBar>
      <div className={key ? "chat has-room" : "chat"}>
        <nav className="rooms" aria-label="Conversations">
          {!rooms && (connected ? <Loading /> : <p className="quiet">Connecting to chat…</p>)}
          <Group title="Projects" rooms={of("project")} />
          {rooms && !complete && <p className="quiet">Project rooms aren't available right now.</p>}
          <Group title="Tasks" rooms={of("task")} />
          <Group title="People" rooms={of("direct")} />
          {rooms && !of("direct").length && <p className="quiet">Write to someone with "New message".</p>}
        </nav>
        {isKind && key ? (
          <OpenRoom key={`${kind}:${key}`} kind={kind} id={key} />
        ) : (
          <p className="empty">Choose a conversation.</p>
        )}
      </div>
      {choosing && <ChoosePerson onClose={() => setChoosing(false)} />}
    </>
  );
}

/** Empty for a direct conversation. */
function projectIn(kind: RoomKind, key: string): string {
  if (kind === "direct") return "";
  return kind === "task" ? projectOf(key.toUpperCase()) : key.toUpperCase();
}

function Group({ title, rooms }: { title: string; rooms: Room[] }) {
  if (!rooms.length) return null;
  return (
    <section>
      <h2>{title}</h2>
      {rooms.map((r) => (
        <NavLink key={r.id} to={`/chat/${r.kind}/${r.key}`} className={r.unread ? "unread" : undefined}>
          <RoomFace room={r} />
          <RoomTitle room={r} />
          {r.unread > 0 ? (
            <span className={r.mentioned || r.kind === "direct" ? "bubble-count loud" : "bubble-count"}>
              {r.mentioned && "@ "}
              {r.unread > 99 ? "99+" : r.unread}
              <span className="sr"> unread{r.mentioned && ", you are mentioned"}</span>
            </span>
          ) : (
            r.lastAt && <time dateTime={r.lastAt}>{when(r.lastAt)}</time>
          )}
        </NavLink>
      ))}
    </section>
  );
}

function RoomFace({ room }: { room: Pick<Room, "kind" | "key"> }) {
  const { people } = useChat();
  if (room.kind === "direct") return <OnlinePhoto person={people[room.key] ?? { id: room.key, name: "" }} />;
  return <i className={`swatch ${toneOf(projectIn(room.kind, room.key))}`} />;
}

function RoomTitle({ room }: { room: Room }) {
  const { people } = useChat();
  if (room.kind === "direct") return <span className="name">{people[room.key]?.name || "Unknown member"}</span>;
  return (
    <span className="name">
      {room.kind === "task" && <span className="key">{room.key}</span>} {room.title}
    </span>
  );
}

function OnlinePhoto({ person }: { person: Person }) {
  const online = useChat().online.includes(person.id);
  return (
    <span className={online ? "face online" : "face"}>
      <Avatar person={person} />
      {online && <span className="sr">online</span>}
    </span>
  );
}

function OpenRoom({ kind, id }: { kind: RoomKind; id: string }) {
  const me = useOutletContext<Me>();
  const { people, online, open, connected } = useChat();
  const project = projectIn(kind, id);
  const members = useMembers(project).data?.filter((m) => !m.hasLeft) ?? [];
  const projectName = useProjects().data?.find((p) => p.key === project)?.name ?? project;
  const directory = useDirectory().data;
  const other = people[id] ?? directory?.find((m) => m.id === id);
  const title = open[`${kind}:${id.toUpperCase()}`]?.room?.title;
  const here = members.filter((m) => online.includes(m.id)).length;
  const everyone = kind === "direct" ? [other, { id: me.id, name: me.name ?? "" }].filter((p) => p !== undefined) : members;

  return (
    <div className="room">
      <header>
        <Link to="/chat" className="round only-narrow" aria-label="All conversations">
          <Icon name="left" />
        </Link>
        {kind === "direct" ? (
          <>
            {other && <PersonName person={other} />}
            <span className="quiet">{connected && (online.includes(id) ? "Online now" : "Not online")}</span>
          </>
        ) : (
          <>
            <h2>{kind === "task" ? `${id.toUpperCase()} ${title ?? ""}` : projectName}</h2>
            <span className="quiet">
              {connected && members.length > 0 && `${here} of ${members.length} online`}
            </span>
            {kind === "task" && (
              <Link to={`/tasks/${id.toUpperCase()}`} className="button">
                Open task
              </Link>
            )}
          </>
        )}
      </header>
      <Conversation kind={kind} id={id} people={everyone} />
    </div>
  );
}

function ChoosePerson({ onClose }: { onClose: () => void }) {
  const me = useOutletContext<Me>();
  const navigate = useNavigate();
  const directory = useDirectory();
  const [text, setText] = useState("");
  const people =
    directory.data?.filter(
      (m) => m.id !== me.id && m.status === "active" && m.name.toLowerCase().includes(text.trim().toLowerCase()),
    ) ?? [];
  const choose = (id: string) => {
    onClose();
    navigate(`/chat/direct/${id}`);
  };
  return (
    <Dialog label="New message" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (people[0]) choose(people[0].id);
        }}
      >
        <h2>New message</h2>
        <label>
          To
          <input autoFocus autoComplete="off" placeholder="Name" value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <ul className="choose">
          {people.slice(0, 8).map((m) => (
            <li key={m.id}>
              <button type="button" onClick={() => choose(m.id)}>
                <OnlinePhoto person={m} /> {m.name}
              </button>
            </li>
          ))}
        </ul>
        {directory.error && <p className="problem">{directory.error.message}</p>}
        {directory.data && !people.length && <p className="quiet">Nobody has this name.</p>}
      </form>
    </Dialog>
  );
}

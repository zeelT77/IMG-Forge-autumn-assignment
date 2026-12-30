import { type FormEvent, Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";

import type { Person } from "../api.ts";
import { chat, type Message, type RoomKind, roomName, useChat, useConversation } from "../chat.ts";
import { useMe, useProjects } from "../data.ts";
import { drafts } from "../prefs.ts";
import { dayName, mentionedIn, piecesOf, timeOf } from "../rules.ts";
import { MentionBox } from "./MentionBox.tsx";
import { PersonButton, PersonPhoto } from "./PersonCard.tsx";
import { toast } from "./Toasts.tsx";

const SAME_BLOCK = 5 * 60_000; // messages closer together share one name and photo

/** One room: the messages, and the box to write in. */
export function Conversation({ kind, id, people }: { kind: RoomKind; id: string; people: Person[] }) {
  const name = roomName(kind, id);
  const me = useMe().data!;
  const conversation = useConversation(kind, id);
  const { connected, people: known, typing, rooms } = useChat();
  const list = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const oldTop = useRef<{ height: number; first: string | undefined } | null>(null);
  const [text, setText] = useState(() => drafts.get(`chat.${name}`));
  const [loadingOlder, setLoadingOlder] = useState(false);
  const messages = conversation?.messages ?? [];
  const room = conversation?.room;
  const newest = messages.at(-1)?.clientId;
  const unread = rooms?.find((r) => r.id === room?.id)?.unread ?? 0;

  // Stay at the end when something new comes, unless you are reading further up.
  // After loading older messages, stay at the message that you were reading.
  useLayoutEffect(() => {
    const box = list.current;
    if (!box) return;
    if (oldTop.current && oldTop.current.first !== messages[0]?.clientId) {
      box.scrollTop += box.scrollHeight - oldTop.current.height;
      oldTop.current = null;
    } else if (atEnd.current || messages.at(-1)?.id === null) box.scrollTop = box.scrollHeight;
  });

  // Seen means: it is on the screen, and the window is in front.
  useEffect(() => {
    const look = () => {
      if (atEnd.current && document.visibilityState === "visible") chat.read(name);
    };
    look();
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [name, newest, unread]);

  function write(next: string) {
    setText(next);
    drafts.set(`chat.${name}`, next);
    if (next.trim()) chat.typing(name);
  }

  function send(event?: FormEvent) {
    event?.preventDefault();
    if (!text.trim() || !room) return;
    chat.send(name, text.trim(), mentionedIn(text, people));
    write("");
  }

  async function older() {
    oldTop.current = { height: list.current?.scrollHeight ?? 0, first: messages[0]?.clientId };
    setLoadingOlder(true);
    try {
      await chat.older(name);
    } catch (error) {
      toast((error as Error).message, "problem");
    }
    setLoadingOlder(false);
  }

  const personOf = (author: string): Person =>
    known[author] ?? people.find((p) => p.id === author) ?? { id: author, name: author === me.id ? (me.name ?? "") : "" };
  const typingNow = typing.filter((t) => t.roomId === room?.id && t.memberId !== me.id).map((t) => personOf(t.memberId).name);

  if (conversation?.error) return <p className="empty">{conversation.error}</p>;
  return (
    <section className="conversation" aria-label="Conversation">
      <div
        ref={list}
        className="messages"
        tabIndex={0}
        role="log"
        aria-label="Messages"
        onScroll={({ currentTarget: box }) => {
          atEnd.current = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
          if (atEnd.current) chat.read(name);
        }}
      >
        {conversation?.more && (
          <button type="button" className="chip older" disabled={loadingOlder} onClick={() => void older()}>
            Show older messages
          </button>
        )}
        {room && !messages.length && <p className="quiet first">Nothing here yet. Write the first message.</p>}
        {!room && connected && <p className="quiet first">Loading…</p>}
        {messages.map((m, i) => (
          <Fragment key={m.clientId}>
            {dayName(m.at) !== (messages[i - 1] && dayName(messages[i - 1]!.at)) && <h3 className="day">{dayName(m.at)}</h3>}
            {isFirstNew(messages, i, conversation!.lastRead, me.id) && <p className="new-line">New</p>}
            <Line
              message={m}
              author={personOf(m.author)}
              mine={m.author === me.id}
              joined={isJoined(messages[i - 1], m) && !isFirstNew(messages, i, conversation!.lastRead, me.id)}
              people={people}
              onRetry={() => chat.retry(name, m, mentionedIn(m.text, people))}
            />
          </Fragment>
        ))}
      </div>
      <p className="typing" role="status">
        {!connected
          ? "Not connected to chat. Trying again…"
          : typingNow.length > 0 && `${typingNow.join(" and ")} ${typingNow.length > 1 ? "are" : "is"} typing…`}
      </p>
      <form className="write" onSubmit={send}>
        <MentionBox
          label={<span className="sr">Your message</span>}
          value={text}
          onChange={write}
          people={people.filter((p) => p.id !== me.id)}
          rows={Math.min(8, Math.max(1, text.split("\n").length))}
          placeholder="Write a message"
          onEnter={send}
        />
        <button type="submit" className="button primary" disabled={!text.trim() || !room}>
          Send
        </button>
      </form>
    </section>
  );
}

const isJoined = (before: Message | undefined, now: Message) =>
  before !== undefined &&
  before.author === now.author &&
  dayName(before.at) === dayName(now.at) &&
  Date.parse(now.at) - Date.parse(before.at) < SAME_BLOCK;

/** The first message from someone else that you had not seen when you came. */
function isFirstNew(messages: Message[], index: number, lastRead: number, me: string): boolean {
  const isNew = (m: Message) => m.id !== null && m.id > lastRead && m.author !== me;
  return lastRead > 0 && isNew(messages[index]!) && !messages.slice(0, index).some((m) => (m.id ?? 0) > lastRead);
}

interface LineProps {
  message: Message;
  author: Person;
  mine: boolean;
  /** Continues the message above, so the name is not repeated. */
  joined: boolean;
  people: Person[];
  onRetry: () => void;
}

function Line({ message, author, mine, joined, people, onRetry }: LineProps) {
  return (
    <div className={`line ${mine ? "mine" : ""} ${joined ? "joined" : ""}`}>
      {!mine && (joined ? <span /> : <PersonPhoto person={author} />)}
      <div className="said">
        {!joined && !mine && <PersonButton person={author}>{author.name || "Unknown member"}</PersonButton>}
        <div className="words">
          <Words text={message.text} people={people} /> <time dateTime={message.at}>{timeOf(message.at)}</time>
        </div>
        {message.id === null && !message.failed && <small className="quiet">Sending…</small>}
        {message.failed && (
          <small className="problem">
            {message.failed}{" "}
            <button type="button" className="link" onClick={onRetry}>
              Send again
            </button>
          </small>
        )}
      </div>
    </div>
  );
}

/** Shows the text as it is. Only addresses, task keys and names become something else. */
function Words({ text, people }: { text: string; people: Person[] }) {
  const projects = useProjects().data?.map((p) => p.key) ?? [];
  return piecesOf(text, projects, people).map((piece, i) => {
    if (piece.kind === "task") return <Link key={i} to={`/tasks/${piece.text}`}>{piece.text}</Link>;
    if (piece.kind === "name") return <strong key={i} className="mention">{piece.text}</strong>;
    if (piece.kind === "address") {
      return (
        <a key={i} href={piece.text} target="_blank" rel="noreferrer">
          {piece.text}
        </a>
      );
    }
    return piece.text;
  });
}

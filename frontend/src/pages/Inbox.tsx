import { Link } from "react-router";

import { api, type Notification } from "../api.ts";
import { PersonPhoto } from "../components/PersonCard.tsx";
import { Loading, PageBar, Problem } from "../components/small.tsx";
import { useAction, useNotifications } from "../data.ts";
import { announce, when } from "../rules.ts";

export function Inbox() {
  const inbox = useNotifications();
  const action = useAction();
  const refresh = [["notifications"]];
  if (inbox.error && !inbox.data) return <Problem error={inbox.error} retry={inbox.refetch} />;

  return (
    <>
      <PageBar title="Inbox">
        {!!inbox.data?.unread && (
          <button
            type="button"
            className="button push"
            disabled={action.isPending}
            onClick={() => action.mutate({ run: api.markAllRead, refresh })}
          >
            Mark all as read
          </button>
        )}
      </PageBar>
      {!inbox.data ? (
        <Loading />
      ) : inbox.data.notifications.length ? (
        <ul className="inbox">
          {inbox.data.notifications.map((n) => (
            <Item key={n.id} item={n} onOpen={() => n.read || action.mutate({ run: () => api.markRead([n.id]), refresh })} />
          ))}
        </ul>
      ) : (
        <div className="empty">
          <p>Nothing here yet. Handoffs, comments and reviews about your tasks will show up here.</p>
        </div>
      )}
    </>
  );
}

function Item({ item, onOpen }: { item: Notification; onOpen: () => void }) {
  return (
    <li className={item.read ? undefined : "unread"}>
      {item.actor ? <PersonPhoto person={item.actor} /> : <img src="/icon.svg" alt="" width="32" height="32" />}
      <div>
        <Link to={`/tasks/${item.taskKey}`} data-task onClick={onOpen}>
          {!item.read && <span className="sr">New: </span>}
          <strong>{item.actor?.name}</strong> {announce(item)}
        </Link>
        <p className="quiet">
          <span className="key">{item.taskKey}</span> {item.taskTitle}
        </p>
        {item.text && <blockquote>{item.text}</blockquote>}
      </div>
      <time dateTime={item.createdAt}>{when(item.createdAt)}</time>
    </li>
  );
}

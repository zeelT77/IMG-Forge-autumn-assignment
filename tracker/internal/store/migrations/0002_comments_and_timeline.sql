-- Comments and the activity timeline, from the Tracker ER diagram.

CREATE TYPE comment_visibility AS ENUM ('public', 'internal');

CREATE TABLE comments (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    task_id       uuid NOT NULL REFERENCES tasks (id),
    author_id     uuid NOT NULL, -- member
    body          text NOT NULL, -- markdown
    mentioned_ids uuid[] NOT NULL DEFAULT '{}', -- members
    visibility    comment_visibility NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    edited_at     timestamptz
);
CREATE INDEX ON comments (task_id, created_at);

-- Rows are only ever added, never changed.
CREATE TABLE activity_events (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    task_id    uuid NOT NULL REFERENCES tasks (id),
    actor_id   uuid, -- member, null for the system
    type       varchar NOT NULL, -- state_changed, handoff, approved, ...
    data       jsonb NOT NULL DEFAULT '{}',
    link_url   varchar,
    -- clock_timestamp keeps the order of rows added in one transaction.
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX ON activity_events (task_id, created_at);

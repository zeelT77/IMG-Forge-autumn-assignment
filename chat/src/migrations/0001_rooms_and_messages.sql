-- Chat stores only the IDs of people. Names and photos belong to Identity.

CREATE TYPE room_kind AS ENUM ('project', 'task', 'direct');

CREATE TABLE rooms (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind       room_kind NOT NULL,
    -- project: "CHK". task: "CHK-142". direct: both member IDs in order, "a:b".
    key        varchar NOT NULL,
    -- The name of the project or task, for showing. Tracker has the real one.
    title      varchar NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (kind, key)
);

CREATE TABLE messages (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    room_id    uuid NOT NULL REFERENCES rooms (id),
    author_id  uuid NOT NULL,
    text       varchar NOT NULL,
    -- Chosen by the browser. If it sends the same message again after a broken
    -- connection, we recognize it.
    client_id  uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (author_id, client_id)
);
CREATE INDEX ON messages (room_id, id);

CREATE TABLE mentions (
    message_id bigint NOT NULL REFERENCES messages (id),
    member_id  uuid NOT NULL,
    PRIMARY KEY (message_id, member_id)
);
CREATE INDEX ON mentions (member_id, message_id);

-- How far each person has read. For a task, a row also means that the person
-- follows the conversation.
CREATE TABLE read_marks (
    room_id      uuid NOT NULL REFERENCES rooms (id),
    member_id    uuid NOT NULL,
    last_read_id bigint NOT NULL DEFAULT 0,
    PRIMARY KEY (room_id, member_id)
);
CREATE INDEX ON read_marks (member_id);

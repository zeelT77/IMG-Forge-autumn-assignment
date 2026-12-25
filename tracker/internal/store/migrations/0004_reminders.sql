-- Notes that members write for themselves.

CREATE TABLE reminders (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    member_id  uuid NOT NULL,
    text       varchar NOT NULL,
    remind_at  timestamptz NOT NULL,
    done_at    timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON reminders (member_id, remind_at) WHERE done_at IS NULL;

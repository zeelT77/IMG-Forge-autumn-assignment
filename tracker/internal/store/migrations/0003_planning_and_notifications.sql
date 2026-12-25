-- Labels, milestones, checklists, dependencies and notifications, from the
-- Tracker ER diagram.

CREATE TABLE labels (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL REFERENCES projects (id),
    name       varchar NOT NULL,
    color      varchar NOT NULL
);
CREATE UNIQUE INDEX labels_name ON labels (project_id, lower(name));

CREATE TABLE task_labels (
    task_id  uuid NOT NULL REFERENCES tasks (id),
    label_id uuid NOT NULL REFERENCES labels (id) ON DELETE CASCADE,
    PRIMARY KEY (task_id, label_id)
);
CREATE INDEX ON task_labels (label_id);

CREATE TABLE milestones (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL REFERENCES projects (id),
    name       varchar NOT NULL,
    due_date   date
);
CREATE UNIQUE INDEX milestones_name ON milestones (project_id, lower(name));

ALTER TABLE tasks ADD COLUMN milestone_id uuid REFERENCES milestones (id) ON DELETE SET NULL;
CREATE INDEX ON tasks (milestone_id);

CREATE TABLE checklist_items (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    task_id    uuid NOT NULL REFERENCES tasks (id),
    text       varchar NOT NULL,
    done       boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX ON checklist_items (task_id, created_at);

-- "blocker" must be finished before "blocked".
CREATE TABLE task_dependencies (
    blocker_id uuid NOT NULL REFERENCES tasks (id),
    blocked_id uuid NOT NULL REFERENCES tasks (id),
    PRIMARY KEY (blocker_id, blocked_id),
    CHECK (blocker_id <> blocked_id)
);
CREATE INDEX ON task_dependencies (blocked_id);

CREATE TABLE notifications (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    member_id  uuid NOT NULL, -- who should know
    task_id    uuid NOT NULL REFERENCES tasks (id),
    actor_id   uuid, -- member, null for the system
    type       varchar NOT NULL,
    text       varchar NOT NULL DEFAULT '',
    read_at    timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX ON notifications (member_id, created_at DESC);

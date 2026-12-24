-- Projects, project roles and tasks, from the Tracker ER diagram.
-- Never edit this file after it has run: add 0002_*.sql instead.
--
-- Members belong to Identity. Here they are plain uuid columns with no foreign
-- key, and member_cache keeps the few fields that Tracker shows.

CREATE TYPE member_kind AS ENUM ('human', 'bot');
CREATE TYPE member_status AS ENUM ('active', 'deactivated', 'graduated');
CREATE TYPE project_status AS ENUM ('active', 'archived');
CREATE TYPE task_state AS ENUM
    ('backlog', 'todo', 'in_progress', 'in_review', 'blocked', 'done', 'cancelled');
CREATE TYPE task_priority AS ENUM ('low', 'medium', 'high', 'urgent');
CREATE TYPE task_type AS ENUM ('feature', 'bug', 'chore', 'docs');

CREATE TABLE member_cache (
    member_id  uuid PRIMARY KEY, -- from Identity
    kind       member_kind NOT NULL,
    name       varchar NOT NULL,
    avatar_url varchar,
    status     member_status NOT NULL,
    version    bigint NOT NULL -- older versions are ignored
);

CREATE TABLE projects (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    key              varchar UNIQUE NOT NULL, -- e.g. CHK
    name             varchar NOT NULL,
    description      text NOT NULL DEFAULT '',
    github_repo      varchar, -- owner/repo
    lead_id          uuid NOT NULL, -- member
    status           project_status NOT NULL DEFAULT 'active',
    next_task_number int NOT NULL DEFAULT 1,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE project_memberships (
    project_id uuid NOT NULL REFERENCES projects (id),
    member_id  uuid NOT NULL, -- member
    role_code  varchar NOT NULL CHECK (role_code IN ('mentor', 'developer')),
    joined_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (project_id, member_id, role_code)
);
CREATE INDEX ON project_memberships (member_id);

CREATE TABLE tasks (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id          uuid NOT NULL REFERENCES projects (id),
    number              int NOT NULL,
    title               varchar NOT NULL,
    description         text NOT NULL DEFAULT '',
    acceptance_criteria text NOT NULL DEFAULT '',
    state               task_state NOT NULL DEFAULT 'backlog',
    priority            task_priority NOT NULL DEFAULT 'medium',
    type                task_type NOT NULL DEFAULT 'feature',
    assignee_id         uuid, -- member
    reviewer_id         uuid, -- member
    created_by          uuid NOT NULL, -- member
    due_date            date,
    estimate            int,
    position            double precision NOT NULL, -- order on the board
    version             int NOT NULL DEFAULT 1, -- +1 per edit
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    UNIQUE (project_id, number)
);
CREATE INDEX ON tasks (assignee_id);

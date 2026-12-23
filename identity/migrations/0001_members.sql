-- Members and platform roles, from the Identity ER diagram.
-- Never edit this file after it has run: add 0002_*.sql instead.

CREATE TYPE member_kind AS ENUM ('human', 'bot');
CREATE TYPE member_status AS ENUM ('active', 'deactivated', 'graduated');

CREATE TABLE members (
    id         uuid PRIMARY KEY,
    kind       member_kind NOT NULL DEFAULT 'human',
    name       varchar NOT NULL,
    email      varchar UNIQUE, -- null for bots
    avatar_url varchar,
    status     member_status NOT NULL DEFAULT 'active',
    version    bigint NOT NULL DEFAULT 1, -- +1 on each change
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE roles (
    id   int PRIMARY KEY,
    code varchar UNIQUE NOT NULL
);

INSERT INTO roles (id, code) VALUES (1, 'admin'), (2, 'mentor'), (3, 'developer');

-- Platform-wide grants only (Admin). Project roles live in Tracker.
CREATE TABLE member_roles (
    member_id uuid NOT NULL REFERENCES members (id),
    role_id   int  NOT NULL REFERENCES roles (id),
    PRIMARY KEY (member_id, role_id)
);

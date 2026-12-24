-- Personal access tokens, from the Identity ER diagram.
-- Only a hash is stored. Losing this table does not leak any token.

CREATE TABLE personal_access_tokens (
    id           uuid PRIMARY KEY,
    member_id    uuid NOT NULL REFERENCES members (id),
    name         varchar NOT NULL,
    token_hash   varchar UNIQUE NOT NULL,
    scopes       text[] NOT NULL, -- tasks:read, tasks:write
    expires_at   timestamptz NOT NULL,
    last_used_at timestamptz,
    revoked_at   timestamptz,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON personal_access_tokens (member_id);

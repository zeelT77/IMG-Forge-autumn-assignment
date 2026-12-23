-- Email and password login. A row here always means a verified email.
-- Only the argon2 hash is stored, never the password.

CREATE TABLE password_credentials (
    member_id     uuid PRIMARY KEY REFERENCES members (id),
    password_hash varchar NOT NULL,
    updated_at    timestamptz NOT NULL DEFAULT now()
);

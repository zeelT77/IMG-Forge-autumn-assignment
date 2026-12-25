-- What members tell others about themselves.

ALTER TABLE members
    ADD COLUMN bio             varchar NOT NULL DEFAULT '',
    ADD COLUMN github_username varchar NOT NULL DEFAULT '';

-- Pull requests and test results, as GitHub tells us about them.

CREATE TYPE pull_request_state AS ENUM ('draft', 'open', 'merged', 'closed');
CREATE TYPE check_state AS ENUM ('running', 'passed', 'failed', 'cancelled');

CREATE TABLE pull_requests (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    task_id         uuid NOT NULL REFERENCES tasks (id),
    repo            varchar NOT NULL, -- owner/repo, in small letters
    number          integer NOT NULL,
    node_id         varchar NOT NULL, -- GitHub's own ID, needed to change it
    installation_id bigint NOT NULL,  -- where our GitHub App is installed
    title           varchar NOT NULL,
    url             varchar NOT NULL,
    branch          varchar NOT NULL,
    author          varchar NOT NULL, -- GitHub name
    head_sha        varchar NOT NULL, -- the newest commit
    state           pull_request_state NOT NULL,
    changed_at      timestamptz NOT NULL, -- by GitHub's clock, so late messages are noticed
    ready_wanted_at timestamptz, -- set until GitHub knows that it is ready for review
    UNIQUE (repo, number)
);
CREATE INDEX ON pull_requests (task_id);
CREATE INDEX ON pull_requests (repo, head_sha);
CREATE INDEX ON pull_requests (ready_wanted_at) WHERE ready_wanted_at IS NOT NULL;

-- The newest run of each workflow for each commit. A result can arrive before the
-- pull request does, so it only knows the commit.
CREATE TABLE github_checks (
    repo        varchar NOT NULL,
    head_sha    varchar NOT NULL,
    workflow_id bigint NOT NULL,
    name        varchar NOT NULL,
    run_id      bigint NOT NULL,
    attempt     integer NOT NULL,
    state       check_state NOT NULL,
    url         varchar NOT NULL,
    PRIMARY KEY (repo, head_sha, workflow_id)
);

-- GitHub sometimes sends the same message twice.
CREATE TABLE github_deliveries (
    delivery_id varchar PRIMARY KEY,
    received_at timestamptz NOT NULL DEFAULT now()
);

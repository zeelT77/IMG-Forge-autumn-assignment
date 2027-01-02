-- Events that must reach RabbitMQ. A row is saved in the same transaction as the
-- change itself, so an event can never be lost, even if RabbitMQ is down.
CREATE TABLE outbox_events (
    position       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, -- keeps them in order
    event_id       uuid UNIQUE NOT NULL,
    type           varchar NOT NULL, -- e.g. task.handed_off
    correlation_id varchar NOT NULL DEFAULT '',
    message        bytea NOT NULL, -- an EventEnvelope from the contracts
    created_at     timestamptz NOT NULL DEFAULT now(),
    published_at   timestamptz -- null: still waiting
);
CREATE INDEX outbox_waiting ON outbox_events (position) WHERE published_at IS NULL;

-- What our AI agents did, step by step.
CREATE TYPE agent_run_state AS ENUM ('running', 'done', 'skipped', 'failed');
CREATE TABLE agent_runs (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    agent          varchar NOT NULL, -- triage, standup or nudge
    trigger_id     varchar NOT NULL, -- why it ran, so that nothing is done twice
    project_id     uuid NOT NULL REFERENCES projects (id),
    task_id        uuid REFERENCES tasks (id), -- null: about the whole project
    state          agent_run_state NOT NULL DEFAULT 'running',
    summary        varchar NOT NULL DEFAULT '',
    model          varchar NOT NULL DEFAULT '',
    steps          jsonb NOT NULL DEFAULT '[]',
    correlation_id varchar NOT NULL DEFAULT '',
    started_at     timestamptz NOT NULL DEFAULT now(),
    finished_at    timestamptz,
    UNIQUE (agent, trigger_id)
);
CREATE INDEX ON agent_runs (project_id, started_at DESC);

-- The AI review on GitHub cannot reach Forge on a laptop. So Forge writes the
-- acceptance criteria of the task below its pull request.
ALTER TABLE pull_requests
    ADD COLUMN brief_wanted_at timestamptz, -- set until the comment is up to date
    ADD COLUMN brief_comment   bigint;      -- GitHub's ID of our comment
CREATE INDEX ON pull_requests (brief_wanted_at) WHERE brief_wanted_at IS NOT NULL;

-- The AI review does not run for a draft. GitHub reports it as skipped, and nobody
-- needs to see that.
ALTER TYPE check_state ADD VALUE 'skipped';

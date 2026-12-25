-- Events that must reach RabbitMQ. A row is saved in the same transaction as the
-- change itself, so an event can never be lost, even if RabbitMQ is down.

CREATE TABLE outbox_events (
    position       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, -- keeps them in order
    event_id       uuid UNIQUE NOT NULL,
    type           varchar NOT NULL, -- e.g. member.updated
    correlation_id varchar NOT NULL DEFAULT '',
    message        bytea NOT NULL, -- an EventEnvelope from the contracts
    created_at     timestamptz NOT NULL DEFAULT now(),
    published_at   timestamptz -- null: still waiting
);
CREATE INDEX outbox_waiting ON outbox_events (position) WHERE published_at IS NULL;

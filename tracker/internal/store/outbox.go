package store

import (
	"context"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/anypb"
	"google.golang.org/protobuf/types/known/timestamppb"

	eventsv1 "forge/tracker/gen/forge/events/v1"
	"forge/tracker/internal/logging"
)

// eventOf says which changes other services hear about, and under which name.
func eventOf(c Change) string {
	switch {
	case c.Type == "created":
		return "task.created"
	case c.Type == "handoff":
		return "task.handed_off"
	case c.Type == "state_changed" && c.Data["to"] == "in_review":
		return "task.submitted_for_review"
	case c.Type == "approved":
		return "task.approved"
	case c.Type == "changes_requested":
		return "task.changes_requested"
	}
	return ""
}

// announce saves an event in the transaction that makes the change. This is the
// outbox pattern, the same as in Identity: events.Publish sends it afterwards.
func announce(ctx context.Context, tx pgx.Tx, taskID, actorID uuid.UUID, c Change) error {
	name := eventOf(c)
	if name == "" {
		return nil
	}
	event := &eventsv1.TaskEvent{TaskId: taskID.String(), ActorId: actorID.String(), Note: c.Data["note"]}
	err := tx.QueryRow(ctx, `
		SELECT p.key || '-' || t.number, p.key, t.title, COALESCE(t.assignee_id::text, '')
		FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = $1`, taskID).
		Scan(&event.TaskKey, &event.ProjectKey, &event.Title, &event.AssigneeId)
	if err != nil {
		return err
	}
	payload, err := anypb.New(event)
	if err != nil {
		return err
	}
	id, correlationID := uuid.New(), logging.CorrelationID(ctx)
	message, err := proto.Marshal(&eventsv1.EventEnvelope{
		EventId: id.String(), Type: name, SchemaVersion: 1,
		OccurredAt: timestamppb.Now(), CorrelationId: correlationID, Payload: payload,
	})
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO outbox_events (event_id, type, correlation_id, message) VALUES ($1, $2, $3, $4)`,
		id, name, correlationID, message)
	return err
}

// WaitingEvent is an event that RabbitMQ does not have yet.
type WaitingEvent struct {
	Position      int64
	Type          string
	CorrelationID string
	Message       []byte
}

// WaitingEvents lists them, oldest first.
func (s *Store) WaitingEvents(ctx context.Context) ([]WaitingEvent, error) {
	rows, _ := s.pool.Query(ctx, `
		SELECT position, type, correlation_id, message
		FROM outbox_events WHERE published_at IS NULL ORDER BY position LIMIT 100`)
	return pgx.CollectRows(rows, pgx.RowToStructByPos[WaitingEvent])
}

// EventSent notes that RabbitMQ has the event.
func (s *Store) EventSent(ctx context.Context, position int64) error {
	_, err := s.pool.Exec(ctx, "UPDATE outbox_events SET published_at = now() WHERE position = $1", position)
	return err
}

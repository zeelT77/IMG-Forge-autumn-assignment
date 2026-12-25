package store

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Every query here also asks for the member, so nobody can reach a reminder of
// someone else, even if they know its ID.

// Reminder is a note that a member wrote for themselves.
type Reminder struct {
	ID       uuid.UUID
	Text     string
	RemindAt time.Time
}

// ReminderChanges says what to change. Nil means: leave it.
type ReminderChanges struct {
	Text     *string
	RemindAt *time.Time
	Done     *bool
}

// Reminders lists the ones that are not done, the earliest first.
func (s *Store) Reminders(ctx context.Context, memberID uuid.UUID) ([]Reminder, error) {
	rows, _ := s.pool.Query(ctx, `
		SELECT id, text, remind_at FROM reminders
		WHERE member_id = $1 AND done_at IS NULL
		ORDER BY remind_at, id`, memberID)
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Reminder])
}

// CreateReminder saves a reminder.
func (s *Store) CreateReminder(ctx context.Context, memberID uuid.UUID, r Reminder) (Reminder, error) {
	err := s.pool.QueryRow(ctx,
		"INSERT INTO reminders (member_id, text, remind_at) VALUES ($1, $2, $3) RETURNING id",
		memberID, r.Text, r.RemindAt).Scan(&r.ID)
	return r, err
}

// UpdateReminder returns ErrNotFound if the member has no such reminder.
func (s *Store) UpdateReminder(
	ctx context.Context, memberID, id uuid.UUID, changes ReminderChanges,
) (Reminder, error) {
	rows, _ := s.pool.Query(ctx, `
		UPDATE reminders
		SET text = COALESCE($3, text),
		    remind_at = COALESCE($4, remind_at),
		    done_at = CASE WHEN $5::boolean THEN now() WHEN NOT $5 THEN NULL ELSE done_at END
		WHERE id = $1 AND member_id = $2
		RETURNING id, text, remind_at`, id, memberID, changes.Text, changes.RemindAt, changes.Done)
	reminder, err := pgx.CollectExactlyOneRow(rows, pgx.RowToStructByPos[Reminder])
	if errors.Is(err, pgx.ErrNoRows) {
		return reminder, ErrNotFound
	}
	return reminder, err
}

// DeleteReminder returns ErrNotFound if the member has no such reminder.
func (s *Store) DeleteReminder(ctx context.Context, memberID, id uuid.UUID) error {
	return oneRow(s.pool.Exec(ctx, "DELETE FROM reminders WHERE id = $1 AND member_id = $2", id, memberID))
}

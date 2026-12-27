package store

import (
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"forge/tracker/internal/progress"
)

// ---- Notifications ----

// Notification is something that a member should know about.
type Notification struct {
	ID        uuid.UUID
	Type      string
	Actor     *Person
	TaskKey   string
	TaskTitle string
	Text      string
	Read      bool
	CreatedAt time.Time
}

// notify saves notifications, but never for the person who did it.
func notify(ctx context.Context, tx pgx.Tx, taskID, actorID uuid.UUID, notices []Notice) error {
	for _, n := range notices {
		if n.MemberID == actorID {
			continue
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO notifications (member_id, task_id, actor_id, type, text)
			VALUES ($1, $2, $3, $4, left($5, 200))`, n.MemberID, taskID, idOrNull(actorID), n.Type, n.Text)
		if err != nil {
			return err
		}
	}
	return nil
}

// notifyUnblocked tells people that nothing holds up their task any more. It
// runs after the finished task has been saved.
func notifyUnblocked(ctx context.Context, tx pgx.Tx, finishedID, actorID uuid.UUID) error {
	_, err := tx.Exec(ctx, `
		INSERT INTO notifications (member_id, task_id, type)
		SELECT t.assignee_id, t.id, 'unblocked'
		FROM task_dependencies d
		JOIN tasks t ON t.id = d.blocked_id
		WHERE d.blocker_id = $1 AND t.assignee_id <> $2 AND t.state NOT IN ('done', 'cancelled')
		  AND NOT EXISTS (
		      SELECT FROM task_dependencies o JOIN tasks b ON b.id = o.blocker_id
		      WHERE o.blocked_id = t.id AND b.state NOT IN ('done', 'cancelled'))`, finishedID, actorID)
	return err
}

// Notifications lists a member's latest ones, and counts all unread ones. It
// leaves out projects that the member no longer belongs to.
func (s *Store) Notifications(
	ctx context.Context, memberID uuid.UUID, seesEverything bool,
) ([]Notification, int, error) {
	const from = `
		FROM notifications n
		JOIN tasks t ON t.id = n.task_id
		JOIN projects p ON p.id = t.project_id
		LEFT JOIN member_cache a ON a.member_id = n.actor_id
		WHERE n.member_id = $1
		  AND ($2 OR p.id IN (SELECT project_id FROM project_memberships WHERE member_id = $1))`
	rows, _ := s.pool.Query(ctx, `
		SELECT n.id, n.type, n.text, n.read_at IS NOT NULL, n.created_at,
		       p.key || '-' || t.number, t.title, n.actor_id, COALESCE(a.name, ''), a.avatar_url`+from+`
		ORDER BY n.created_at DESC, n.id
		LIMIT 50`, memberID, seesEverything)
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Notification, error) {
		var n Notification
		var actorID *uuid.UUID
		var actor Person
		err := row.Scan(&n.ID, &n.Type, &n.Text, &n.Read, &n.CreatedAt, &n.TaskKey, &n.TaskTitle,
			&actorID, &actor.Name, &actor.AvatarURL)
		n.Actor = personOrNil(actorID, actor)
		return n, err
	})
	if err != nil {
		return nil, 0, err
	}
	var unread int
	err = s.pool.QueryRow(ctx, "SELECT count(*)"+from+" AND n.read_at IS NULL", memberID, seesEverything).Scan(&unread)
	return list, unread, err
}

// MarkRead marks some of a member's notifications as read, or all if ids is empty.
func (s *Store) MarkRead(ctx context.Context, memberID uuid.UUID, ids []uuid.UUID) error {
	if ids == nil {
		ids = []uuid.UUID{}
	}
	_, err := s.pool.Exec(ctx, `
		UPDATE notifications SET read_at = now()
		WHERE member_id = $1 AND read_at IS NULL AND (cardinality($2::uuid[]) = 0 OR id = ANY ($2))`,
		memberID, ids)
	return err
}

// ---- Progress ----

// Finished lists a member's approved tasks, newest first, with what we need to
// count points. Tasks that they approved themselves do not count.
func (s *Store) Finished(ctx context.Context, memberID uuid.UUID) ([]progress.Task, error) {
	rows, _ := s.pool.Query(ctx, `
		SELECT p.key || '-' || t.number, t.title, t.type, COALESCE(t.estimate, 0),
		       COALESCE(t.due_date::text, ''), approved.created_at, submitted.created_at,
		       NOT EXISTS (
		           SELECT FROM activity_events e
		           WHERE e.task_id = t.id AND e.actor_id <> t.assignee_id
		             AND (e.type = 'changes_requested'
		                  OR (e.type = 'state_changed' AND e.data->>'from' = 'in_review'
		                      AND e.data->>'to' IN ('todo', 'in_progress')))),
		       EXISTS (SELECT FROM task_dependencies d WHERE d.blocker_id = t.id)
		FROM tasks t
		JOIN projects p ON p.id = t.project_id
		JOIN LATERAL (
		    SELECT e.actor_id, e.created_at FROM activity_events e
		    WHERE e.task_id = t.id AND e.type = 'approved'
		    ORDER BY e.created_at DESC LIMIT 1) approved ON true
		LEFT JOIN LATERAL (
		    SELECT e.created_at FROM activity_events e
		    WHERE e.task_id = t.id AND e.type = 'state_changed' AND e.data->>'to' = 'in_review'
		    ORDER BY e.created_at DESC LIMIT 1) submitted ON true
		WHERE t.assignee_id = $1 AND t.state = 'done' AND approved.actor_id <> $1
		ORDER BY approved.created_at DESC`, memberID)
	return pgx.CollectRows(rows, pgx.RowToStructByPos[progress.Task])
}

// Reviews lists when a member first decided about each task of someone else.
func (s *Store) Reviews(ctx context.Context, memberID uuid.UUID) ([]time.Time, error) {
	rows, _ := s.pool.Query(ctx, `
		SELECT min(e.created_at)
		FROM activity_events e
		JOIN tasks t ON t.id = e.task_id
		WHERE e.actor_id = $1 AND e.type IN ('approved', 'changes_requested') AND t.assignee_id <> $1
		GROUP BY t.id`, memberID)
	return pgx.CollectRows(rows, pgx.RowTo[time.Time])
}

// FinishedSince lists when a project's done tasks were approved.
func (s *Store) FinishedSince(ctx context.Context, projectID uuid.UUID, since time.Time) ([]time.Time, error) {
	rows, _ := s.pool.Query(ctx, `
		SELECT max(e.created_at)
		FROM tasks t
		JOIN activity_events e ON e.task_id = t.id AND e.type = 'approved'
		WHERE t.project_id = $1 AND t.state = 'done'
		GROUP BY t.id
		HAVING max(e.created_at) >= $2`, projectID, since)
	return pgx.CollectRows(rows, pgx.RowTo[time.Time])
}

// JustFinished lists the project's newest done tasks.
func (s *Store) JustFinished(ctx context.Context, projectID uuid.UUID, since time.Time) ([]Task, error) {
	rows, _ := s.pool.Query(ctx, selectTask+`
		JOIN LATERAL (
		    SELECT max(e.created_at) AS finished_at FROM activity_events e
		    WHERE e.task_id = t.id AND e.type = 'approved') f ON true
		WHERE t.project_id = $1 AND t.state = 'done' AND f.finished_at >= $2
		ORDER BY f.finished_at DESC
		LIMIT 20`, projectID, since)
	return pgx.CollectRows(rows, scanTask)
}

// Kudos is a kind word that came with an approval.
type Kudos struct {
	From    Person
	To      Person
	TaskKey string
	Text    string
}

// LatestKudos lists the newest kind words in a project.
func (s *Store) LatestKudos(ctx context.Context, projectID uuid.UUID) ([]Kudos, error) {
	rows, _ := s.pool.Query(ctx, `
		SELECT e.actor_id, COALESCE(a.name, ''), a.avatar_url,
		       t.assignee_id, COALESCE(m.name, ''), m.avatar_url,
		       p.key || '-' || t.number, e.data->>'note'
		FROM activity_events e
		JOIN tasks t ON t.id = e.task_id
		JOIN projects p ON p.id = t.project_id
		LEFT JOIN member_cache a ON a.member_id = e.actor_id
		LEFT JOIN member_cache m ON m.member_id = t.assignee_id
		WHERE p.id = $1 AND e.type = 'approved' AND e.data ? 'note'
		  AND t.assignee_id IS NOT NULL AND t.assignee_id <> e.actor_id
		ORDER BY e.created_at DESC
		LIMIT 10`, projectID)
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Kudos, error) {
		var k Kudos
		err := row.Scan(&k.From.ID, &k.From.Name, &k.From.AvatarURL,
			&k.To.ID, &k.To.Name, &k.To.AvatarURL, &k.TaskKey, &k.Text)
		return k, err
	})
}

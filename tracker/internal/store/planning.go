package store

import (
	"context"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Label is a coloured word on tasks.
type Label struct {
	ID    uuid.UUID
	Name  string
	Color string
}

// Milestone groups tasks that belong to one goal.
type Milestone struct {
	ID         uuid.UUID
	Name       string
	DueDate    string // YYYY-MM-DD, or empty
	TasksDone  int32
	TasksTotal int32
}

// ChecklistItem is one small step of a task.
type ChecklistItem struct {
	ID   uuid.UUID
	Text string
	Done bool
}

// ---- Labels ----

// Labels lists a project's labels.
func (s *Store) Labels(ctx context.Context, projectID uuid.UUID) ([]Label, error) {
	rows, _ := s.pool.Query(ctx, `
		SELECT id, name, color FROM labels WHERE project_id = $1 ORDER BY lower(name)`, projectID)
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Label])
}

// CreateLabel adds a label to a project.
func (s *Store) CreateLabel(ctx context.Context, projectID uuid.UUID, l Label) (Label, error) {
	err := s.pool.QueryRow(ctx, `
		INSERT INTO labels (project_id, name, color) VALUES ($1, $2, $3) RETURNING id`,
		projectID, l.Name, l.Color).Scan(&l.ID)
	if isTaken(err) {
		return l, ErrNameTaken
	}
	return l, err
}

// DeleteLabel removes a label, also from its tasks.
func (s *Store) DeleteLabel(ctx context.Context, projectID, labelID uuid.UUID) error {
	return oneRow(s.pool.Exec(ctx, "DELETE FROM labels WHERE id = $1 AND project_id = $2", labelID, projectID))
}

// setLabels makes these the only labels of a task.
func setLabels(ctx context.Context, tx pgx.Tx, taskID uuid.UUID, labels []Label) error {
	ids := []uuid.UUID{}
	for _, label := range labels {
		ids = append(ids, label.ID)
	}
	_, err := tx.Exec(ctx, "DELETE FROM task_labels WHERE task_id = $1 AND label_id <> ALL ($2)", taskID, ids)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO task_labels (task_id, label_id) SELECT $1, unnest($2::uuid[])
		ON CONFLICT DO NOTHING`, taskID, ids)
	return err
}

// ---- Milestones ----

// Milestones lists a project's milestones with their progress.
func (s *Store) Milestones(ctx context.Context, projectID uuid.UUID) ([]Milestone, error) {
	rows, _ := s.pool.Query(ctx, `
		SELECT m.id, m.name, COALESCE(m.due_date::text, ''),
		       count(t.id) FILTER (WHERE t.state = 'done'), count(t.id)
		FROM milestones m
		LEFT JOIN tasks t ON t.milestone_id = m.id AND t.state <> 'cancelled'
		WHERE m.project_id = $1
		GROUP BY m.id
		ORDER BY m.due_date NULLS LAST, lower(m.name)`, projectID)
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Milestone])
}

// CreateMilestone adds a milestone to a project.
func (s *Store) CreateMilestone(ctx context.Context, projectID uuid.UUID, m Milestone) (Milestone, error) {
	err := s.pool.QueryRow(ctx, `
		INSERT INTO milestones (project_id, name, due_date) VALUES ($1, $2, NULLIF($3, '')::date)
		RETURNING id`, projectID, m.Name, m.DueDate).Scan(&m.ID)
	if isTaken(err) {
		return m, ErrNameTaken
	}
	return m, err
}

// UpdateMilestone changes a milestone's name and date.
func (s *Store) UpdateMilestone(ctx context.Context, projectID uuid.UUID, m Milestone) error {
	err := oneRow(s.pool.Exec(ctx, `
		UPDATE milestones SET name = $3, due_date = NULLIF($4, '')::date
		WHERE id = $1 AND project_id = $2`, m.ID, projectID, m.Name, m.DueDate))
	if isTaken(err) {
		return ErrNameTaken
	}
	return err
}

// DeleteMilestone removes a milestone. Its tasks stay.
func (s *Store) DeleteMilestone(ctx context.Context, projectID, id uuid.UUID) error {
	return oneRow(s.pool.Exec(ctx, "DELETE FROM milestones WHERE id = $1 AND project_id = $2", id, projectID))
}

// ---- Checklists ----

// Checklist lists the steps of a task, oldest first.
func (s *Store) Checklist(ctx context.Context, taskID uuid.UUID) ([]ChecklistItem, error) {
	rows, _ := s.pool.Query(ctx, `
		SELECT id, text, done FROM checklist_items WHERE task_id = $1 ORDER BY created_at, id`, taskID)
	return pgx.CollectRows(rows, pgx.RowToStructByPos[ChecklistItem])
}

// AddChecklistItem adds a step to a task.
func (s *Store) AddChecklistItem(ctx context.Context, taskID uuid.UUID, text string) (ChecklistItem, error) {
	item := ChecklistItem{Text: text}
	err := s.pool.QueryRow(ctx, `
		INSERT INTO checklist_items (task_id, text) VALUES ($1, $2) RETURNING id`, taskID, text).Scan(&item.ID)
	return item, err
}

// UpdateChecklistItem changes what is not nil.
func (s *Store) UpdateChecklistItem(
	ctx context.Context, taskID, itemID uuid.UUID, text *string, done *bool,
) (ChecklistItem, error) {
	item := ChecklistItem{ID: itemID}
	err := s.pool.QueryRow(ctx, `
		UPDATE checklist_items SET text = COALESCE($3, text), done = COALESCE($4, done)
		WHERE id = $1 AND task_id = $2
		RETURNING text, done`, itemID, taskID, text, done).Scan(&item.Text, &item.Done)
	return item, notFound(err)
}

// RemoveChecklistItem deletes a step.
func (s *Store) RemoveChecklistItem(ctx context.Context, taskID, itemID uuid.UUID) error {
	return oneRow(s.pool.Exec(ctx, "DELETE FROM checklist_items WHERE id = $1 AND task_id = $2", itemID, taskID))
}

// ---- Dependencies ----

// Blockers lists the tasks that must be finished before this one.
func (s *Store) Blockers(ctx context.Context, taskID uuid.UUID) ([]Task, error) {
	rows, _ := s.pool.Query(ctx, selectTask+`
		JOIN task_dependencies d ON d.blocker_id = t.id
		WHERE d.blocked_id = $1 ORDER BY t.number`, taskID)
	return pgx.CollectRows(rows, scanTask)
}

// Blocks lists the tasks that wait for this one.
func (s *Store) Blocks(ctx context.Context, taskID uuid.UUID) ([]Task, error) {
	rows, _ := s.pool.Query(ctx, selectTask+`
		JOIN task_dependencies d ON d.blocked_id = t.id
		WHERE d.blocker_id = $1 ORDER BY t.number`, taskID)
	return pgx.CollectRows(rows, scanTask)
}

// AddBlocker makes a task wait for another one. Doing it twice changes nothing.
func (s *Store) AddBlocker(ctx context.Context, task, blocker Task, actorID uuid.UUID, change Change) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// One change at a time in each project. Otherwise "A waits for B" and
		// "B waits for A" could both pass the check below at the same moment.
		_, err := tx.Exec(ctx, "SELECT FROM projects WHERE key = $1 FOR UPDATE", task.ProjectKey)
		if err != nil {
			return err
		}
		// Follow the arrows from the task. If we reach the blocker, it already
		// waits for the task, directly or through others.
		var cycle bool
		err = tx.QueryRow(ctx, `
			WITH RECURSIVE waiting (id) AS (
			    SELECT $1::uuid
			    UNION
			    SELECT d.blocked_id FROM task_dependencies d JOIN waiting w ON d.blocker_id = w.id
			)
			SELECT EXISTS (SELECT FROM waiting WHERE id = $2)`, task.ID, blocker.ID).Scan(&cycle)
		if err != nil {
			return err
		}
		if cycle {
			return ErrCycle
		}
		added, err := tx.Exec(ctx, `
			INSERT INTO task_dependencies (blocker_id, blocked_id) VALUES ($1, $2)
			ON CONFLICT DO NOTHING`, blocker.ID, task.ID)
		if err != nil || added.RowsAffected() == 0 {
			return err
		}
		return addActivity(ctx, tx, task.ID, actorID, change)
	})
}

// RemoveBlocker makes a task stop waiting for another one.
func (s *Store) RemoveBlocker(ctx context.Context, task, blocker Task, actorID uuid.UUID, change Change) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		err := oneRow(tx.Exec(ctx, `
			DELETE FROM task_dependencies WHERE blocker_id = $1 AND blocked_id = $2`, blocker.ID, task.ID))
		if err != nil {
			return err
		}
		return addActivity(ctx, tx, task.ID, actorID, change)
	})
}

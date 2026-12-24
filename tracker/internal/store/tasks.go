package store

import (
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Task is one row of tasks, with the people on it.
type Task struct {
	ID                 uuid.UUID
	ProjectKey         string
	Number             int32
	Title              string
	Description        string
	AcceptanceCriteria string
	State              string
	Priority           string
	Type               string
	CreatedBy          Person
	Assignee           *Person
	Version            int32
	CreatedAt          time.Time
	UpdatedAt          time.Time
}

const selectTask = `
	SELECT t.id, p.key, t.number, t.title, t.description, t.acceptance_criteria,
	       t.state, t.priority, t.type, t.version, t.created_at, t.updated_at,
	       t.created_by, COALESCE(c.name, ''), c.avatar_url,
	       t.assignee_id, COALESCE(a.name, ''), a.avatar_url
	FROM tasks t
	JOIN projects p ON p.id = t.project_id
	LEFT JOIN member_cache c ON c.member_id = t.created_by
	LEFT JOIN member_cache a ON a.member_id = t.assignee_id`

func scanTask(row pgx.CollectableRow) (Task, error) {
	var t Task
	var assigneeID *uuid.UUID
	var assignee Person
	err := row.Scan(&t.ID, &t.ProjectKey, &t.Number, &t.Title, &t.Description, &t.AcceptanceCriteria,
		&t.State, &t.Priority, &t.Type, &t.Version, &t.CreatedAt, &t.UpdatedAt,
		&t.CreatedBy.ID, &t.CreatedBy.Name, &t.CreatedBy.AvatarURL,
		&assigneeID, &assignee.Name, &assignee.AvatarURL)
	if assigneeID != nil {
		assignee.ID = *assigneeID
		t.Assignee = &assignee
	}
	return t, err
}

// CreateTask adds a task and gives it the project's next number.
func (s *Store) CreateTask(ctx context.Context, projectID uuid.UUID, t Task) (Task, error) {
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// The UPDATE locks the project row until the end of the transaction,
		// so two tasks created together cannot get the same number.
		err := tx.QueryRow(ctx, `
			UPDATE projects SET next_task_number = next_task_number + 1
			WHERE id = $1
			RETURNING next_task_number - 1`, projectID).Scan(&t.Number)
		if err != nil {
			return err
		}
		err = tx.QueryRow(ctx, `
			INSERT INTO tasks (project_id, number, title, description, acceptance_criteria,
			                   priority, type, created_by, position)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
			RETURNING id`,
			projectID, t.Number, t.Title, t.Description, t.AcceptanceCriteria,
			t.Priority, t.Type, t.CreatedBy.ID, float64(t.Number)).Scan(&t.ID)
		if err != nil {
			return err
		}
		return addActivity(ctx, tx, t.ID, t.CreatedBy.ID, Change{Type: "created"})
	})
	if err != nil {
		return Task{}, notFound(err)
	}
	return s.TaskByID(ctx, t.ID)
}

// TaskByID finds a task by its uuid.
func (s *Store) TaskByID(ctx context.Context, id uuid.UUID) (Task, error) {
	rows, _ := s.pool.Query(ctx, selectTask+" WHERE t.id = $1", id)
	t, err := pgx.CollectExactlyOneRow(rows, scanTask)
	return t, notFound(err)
}

// TaskByKey finds a task by its project key and number, e.g. CHK and 142.
func (s *Store) TaskByKey(ctx context.Context, projectKey string, number int32) (Task, error) {
	rows, _ := s.pool.Query(ctx, selectTask+" WHERE p.key = $1 AND t.number = $2", projectKey, number)
	t, err := pgx.CollectExactlyOneRow(rows, scanTask)
	return t, notFound(err)
}

// ChangeTask changes one task safely. It locks the task, lets decide look at the
// current values and edit them, then saves the task and its timeline together.
// If decide returns an error or no changes, nothing is saved.
func (s *Store) ChangeTask(
	ctx context.Context, id, actorID uuid.UUID, decide func(*Task) ([]Change, error),
) (Task, error) {
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// FOR UPDATE makes a second person wait here until we are finished.
		rows, _ := tx.Query(ctx, selectTask+" WHERE t.id = $1 FOR UPDATE OF t", id)
		task, err := pgx.CollectExactlyOneRow(rows, scanTask)
		if err != nil {
			return err
		}
		changes, err := decide(&task)
		if err != nil || len(changes) == 0 {
			return err
		}

		var assigneeID *uuid.UUID
		if task.Assignee != nil {
			assigneeID = &task.Assignee.ID
		}
		_, err = tx.Exec(ctx, `
			UPDATE tasks
			SET title = $2, description = $3, acceptance_criteria = $4, state = $5,
			    priority = $6, type = $7, assignee_id = $8,
			    version = version + 1, updated_at = now()
			WHERE id = $1`,
			id, task.Title, task.Description, task.AcceptanceCriteria, task.State,
			task.Priority, task.Type, assigneeID)
		if err != nil {
			return err
		}
		for _, change := range changes {
			if err := addActivity(ctx, tx, id, actorID, change); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return Task{}, notFound(err)
	}
	return s.TaskByID(ctx, id)
}

// TaskFilter chooses tasks from a project. Empty fields match everything.
type TaskFilter struct {
	State      string
	Priority   string
	AssigneeID *uuid.UUID
	After      int32 // only tasks with a higher number
	Limit      int
}

// Tasks lists a project's tasks in order of number.
func (s *Store) Tasks(ctx context.Context, projectID uuid.UUID, f TaskFilter) ([]Task, error) {
	rows, _ := s.pool.Query(ctx, selectTask+`
		WHERE t.project_id = $1 AND t.number > $2
		  AND ($3 = '' OR t.state::text = $3)
		  AND ($4 = '' OR t.priority::text = $4)
		  AND ($5::uuid IS NULL OR t.assignee_id = $5)
		ORDER BY t.number
		LIMIT $6`, projectID, f.After, f.State, f.Priority, f.AssigneeID, f.Limit)
	return pgx.CollectRows(rows, scanTask)
}

// OpenTasksOf lists a member's unfinished tasks, most urgent first. It leaves
// out archived projects, and projects that the member no longer belongs to.
func (s *Store) OpenTasksOf(ctx context.Context, memberID uuid.UUID) ([]Task, error) {
	rows, _ := s.pool.Query(ctx, selectTask+`
		WHERE t.assignee_id = $1 AND t.state NOT IN ('done', 'cancelled')
		  AND p.status = 'active'
		  AND p.id IN (SELECT project_id FROM project_memberships WHERE member_id = $1)
		ORDER BY t.priority DESC, t.created_at
		LIMIT 200`, memberID)
	return pgx.CollectRows(rows, scanTask)
}

// SearchTasks finds tasks whose key, title or description contains the text.
// strpos looks for plain text, so % and _ have no special meaning.
func (s *Store) SearchTasks(
	ctx context.Context, text, projectKey string, memberID uuid.UUID, seesEverything bool,
) ([]Task, error) {
	rows, _ := s.pool.Query(ctx, selectTask+`
		WHERE (strpos(lower(t.title), lower($1)) > 0
		       OR strpos(lower(t.description), lower($1)) > 0
		       OR strpos(lower(p.key || '-' || t.number), lower($1)) > 0)
		  AND ($2 = '' OR p.key = $2)
		  AND ($4 OR p.id IN (SELECT project_id FROM project_memberships WHERE member_id = $3))
		ORDER BY t.updated_at DESC, t.id
		LIMIT 50`, text, projectKey, memberID, seesEverything)
	return pgx.CollectRows(rows, scanTask)
}

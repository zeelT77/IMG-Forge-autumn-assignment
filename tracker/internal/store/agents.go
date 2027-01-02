package store

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// AgentRun is one piece of work of an AI agent.
type AgentRun struct {
	ID            uuid.UUID
	Agent         string
	ProjectKey    string
	TaskKey       string // empty: about the whole project
	State         string
	Summary       string
	Model         string
	Steps         []AgentStep
	CorrelationID string
	StartedAt     time.Time
	FinishedAt    *time.Time
}

// AgentStep is one tool call, or one question to the AI.
type AgentStep struct {
	Name         string
	Input        string
	Output       string
	Failed       bool
	Milliseconds uint32
}

// StartAgentRun notes that an agent begins. It returns false if the same work has
// been finished before. After a failure, the work may start again.
func (s *Store) StartAgentRun(
	ctx context.Context, agent, triggerID string, projectID uuid.UUID, taskID *uuid.UUID, correlationID string,
) (uuid.UUID, bool, error) {
	var id uuid.UUID
	err := s.pool.QueryRow(ctx, `
		INSERT INTO agent_runs AS old (agent, trigger_id, project_id, task_id, correlation_id)
		VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (agent, trigger_id) DO UPDATE SET
		    state = 'running', summary = '', steps = '[]', started_at = now(), finished_at = NULL,
		    correlation_id = excluded.correlation_id
		WHERE old.state IN ('running', 'failed')
		RETURNING id`, agent, triggerID, projectID, taskID, correlationID).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return id, false, nil
	}
	return id, err == nil, err
}

// FinishAgentRun saves the result and every step.
func (s *Store) FinishAgentRun(ctx context.Context, run AgentRun) error {
	if run.Steps == nil {
		run.Steps = []AgentStep{}
	}
	changed, err := s.pool.Exec(ctx, `
		UPDATE agent_runs SET state = $2, summary = $3, model = $4, steps = $5, finished_at = now()
		WHERE id = $1 AND state = 'running'`, run.ID, run.State, run.Summary, run.Model, run.Steps)
	if err == nil && changed.RowsAffected() == 0 {
		return ErrNotFound
	}
	return err
}

// AgentRuns lists a project's runs, the newest first.
func (s *Store) AgentRuns(ctx context.Context, projectID uuid.UUID, agent string, limit int) ([]AgentRun, error) {
	rows, _ := s.pool.Query(ctx, `
		SELECT r.id, r.agent, p.key, COALESCE(p.key || '-' || t.number, ''), r.state, r.summary, r.model,
		       r.steps, r.correlation_id, r.started_at, r.finished_at
		FROM agent_runs r
		JOIN projects p ON p.id = r.project_id
		LEFT JOIN tasks t ON t.id = r.task_id
		WHERE r.project_id = $1 AND ($2 = '' OR r.agent = $2)
		ORDER BY r.started_at DESC, r.id
		LIMIT $3`, projectID, agent, limit)
	return pgx.CollectRows(rows, pgx.RowToStructByPos[AgentRun])
}

// ProjectActivity is one line of some task's timeline.
type ProjectActivity struct {
	TaskKey   string
	TaskTitle string
	Activity  Activity
}

// ProjectActivities lists what happened in a project since then, oldest first.
func (s *Store) ProjectActivities(
	ctx context.Context, projectID uuid.UUID, since time.Time,
) ([]ProjectActivity, error) {
	rows, _ := s.pool.Query(ctx, `
		SELECT * FROM (
		    SELECT p.key || '-' || t.number, t.title, e.type, e.data, e.created_at,
		           e.actor_id, COALESCE(a.name, ''), (e.data->>'to_id')::uuid, COALESCE(m.name, '')
		    FROM activity_events e
		    JOIN tasks t ON t.id = e.task_id
		    JOIN projects p ON p.id = t.project_id
		    LEFT JOIN member_cache a ON a.member_id = e.actor_id
		    LEFT JOIN member_cache m ON m.member_id = (e.data->>'to_id')::uuid
		    WHERE t.project_id = $1 AND e.created_at >= $2
		    ORDER BY e.created_at DESC
		    LIMIT 200
		) newest ORDER BY created_at`, projectID, since)
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (ProjectActivity, error) {
		var p ProjectActivity
		var actorID, toID *uuid.UUID
		var actor, to Person
		err := row.Scan(&p.TaskKey, &p.TaskTitle, &p.Activity.Type, &p.Activity.Data, &p.Activity.CreatedAt,
			&actorID, &actor.Name, &toID, &to.Name)
		p.Activity.Actor = personOrNil(actorID, actor)
		p.Activity.ToPerson = personOrNil(toID, to)
		delete(p.Activity.Data, "from_id")
		delete(p.Activity.Data, "to_id")
		return p, err
	})
}

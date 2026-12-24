// Package store holds all of Tracker's SQL.
package store

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/joho/godotenv"
)

var (
	// ErrNotFound means that no row matched.
	ErrNotFound = errors.New("not found")
	// ErrKeyTaken means that another project already uses the key.
	ErrKeyTaken = errors.New("project key is taken")
)

// Member is the small copy of an Identity member that Tracker keeps.
type Member struct {
	ID        uuid.UUID
	Kind      string
	Name      string
	AvatarURL *string
	Status    string
	Version   int64
}

// Person is what we show about a member next to a project or task.
type Person struct {
	ID        uuid.UUID
	Name      string
	AvatarURL *string
}

// Project is one row of projects, with its lead.
type Project struct {
	ID          uuid.UUID
	Key         string
	Name        string
	Description string
	GithubRepo  *string
	Lead        Person
	Status      string
}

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

// Store runs queries on the Tracker database.
type Store struct {
	pool *pgxpool.Pool
}

// Config says where the database is and how to log in. The password comes from
// TRACKER_DB_PASSWORD, which is read from deploy/.env when running locally.
func Config() (*pgxpool.Config, error) {
	if err := loadEnvFile(); err != nil {
		return nil, err
	}
	password := os.Getenv("TRACKER_DB_PASSWORD")
	if password == "" {
		return nil, errors.New("TRACKER_DB_PASSWORD is not set: run from tracker/ and check deploy/.env")
	}

	config, err := pgxpool.ParseConfig(fmt.Sprintf(
		"host=%s port=%s dbname=tracker user=tracker_svc connect_timeout=5",
		envOr("TRACKER_DB_HOST", "127.0.0.1"), envOr("TRACKER_DB_PORT", "5432")))
	if err != nil {
		return nil, err
	}
	config.ConnConfig.Password = password
	return config, nil
}

// loadEnvFile looks for deploy/.env in this folder and the ones above it, because
// Go runs each test inside its own package folder.
func loadEnvFile() error {
	for _, up := range []string{"", "..", "../..", "../../.."} {
		path := filepath.Join(up, "deploy", ".env")
		if _, err := os.Stat(path); err != nil {
			continue
		}
		if err := godotenv.Load(path); err != nil {
			return fmt.Errorf("cannot read %s: %w", path, err)
		}
		return nil
	}
	return nil // in Docker the variables are already set
}

func envOr(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

// Open connects to the database and creates any missing tables.
func Open(ctx context.Context, config *pgxpool.Config) (*Store, error) {
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return nil, err
	}
	if err := migrate(ctx, pool); err != nil {
		pool.Close()
		return nil, err
	}
	return &Store{pool: pool}, nil
}

// Close closes every connection.
func (s *Store) Close() { s.pool.Close() }

// ---- Members ----

// SaveMember adds a member to the cache, or updates it if this copy is newer.
func (s *Store) SaveMember(ctx context.Context, m Member) error {
	_, err := s.pool.Exec(ctx, `
		INSERT INTO member_cache (member_id, kind, name, avatar_url, status, version)
		VALUES ($1, $2, $3, $4, $5, $6)
		ON CONFLICT (member_id) DO UPDATE
		SET kind = excluded.kind, name = excluded.name, avatar_url = excluded.avatar_url,
		    status = excluded.status, version = excluded.version
		WHERE member_cache.version < excluded.version`,
		m.ID, m.Kind, m.Name, m.AvatarURL, m.Status, m.Version)
	return err
}

// Member reads a member from the cache.
func (s *Store) Member(ctx context.Context, id uuid.UUID) (Member, error) {
	m := Member{ID: id}
	err := s.pool.QueryRow(ctx, `
		SELECT kind, name, avatar_url, status, version
		FROM member_cache WHERE member_id = $1`, id).
		Scan(&m.Kind, &m.Name, &m.AvatarURL, &m.Status, &m.Version)
	return m, notFound(err)
}

// ---- Projects ----

const selectProject = `
	SELECT p.id, p.key, p.name, p.description, p.github_repo, p.status,
	       p.lead_id, COALESCE(l.name, ''), l.avatar_url
	FROM projects p
	LEFT JOIN member_cache l ON l.member_id = p.lead_id`

func scanProject(row pgx.CollectableRow) (Project, error) {
	var p Project
	err := row.Scan(&p.ID, &p.Key, &p.Name, &p.Description, &p.GithubRepo, &p.Status,
		&p.Lead.ID, &p.Lead.Name, &p.Lead.AvatarURL)
	return p, err
}

// CreateProject adds a project and makes its lead a mentor, both or neither.
func (s *Store) CreateProject(ctx context.Context, p Project) (Project, error) {
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `
			INSERT INTO projects (key, name, description, github_repo, lead_id)
			VALUES ($1, $2, $3, $4, $5)
			RETURNING id`,
			p.Key, p.Name, p.Description, p.GithubRepo, p.Lead.ID).Scan(&p.ID)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `
			INSERT INTO project_memberships (project_id, member_id, role_code)
			VALUES ($1, $2, 'mentor')`, p.ID, p.Lead.ID)
		return err
	})
	const uniqueViolation = "23505"
	if pgErr, ok := errors.AsType[*pgconn.PgError](err); ok && pgErr.Code == uniqueViolation {
		return Project{}, ErrKeyTaken
	}
	if err != nil {
		return Project{}, err
	}
	return s.Project(ctx, p.Key)
}

// Project finds a project by its key.
func (s *Store) Project(ctx context.Context, key string) (Project, error) {
	rows, _ := s.pool.Query(ctx, selectProject+" WHERE p.key = $1", key)
	p, err := pgx.CollectExactlyOneRow(rows, scanProject)
	return p, notFound(err)
}

// Projects lists every project.
func (s *Store) Projects(ctx context.Context) ([]Project, error) {
	rows, _ := s.pool.Query(ctx, selectProject+" ORDER BY p.key")
	return pgx.CollectRows(rows, scanProject)
}

// ProjectsOf lists the projects that a member belongs to.
func (s *Store) ProjectsOf(ctx context.Context, memberID uuid.UUID) ([]Project, error) {
	rows, _ := s.pool.Query(ctx, selectProject+`
		WHERE p.id IN (SELECT project_id FROM project_memberships WHERE member_id = $1)
		ORDER BY p.key`, memberID)
	return pgx.CollectRows(rows, scanProject)
}

// AddProjectMember gives a member a role. Doing it twice changes nothing.
func (s *Store) AddProjectMember(ctx context.Context, projectID, memberID uuid.UUID, role string) error {
	_, err := s.pool.Exec(ctx, `
		INSERT INTO project_memberships (project_id, member_id, role_code)
		VALUES ($1, $2, $3)
		ON CONFLICT DO NOTHING`, projectID, memberID, role)
	return err
}

// Roles returns the roles that a member has in a project. None means no access.
func (s *Store) Roles(ctx context.Context, projectKey string, memberID uuid.UUID) ([]string, error) {
	rows, _ := s.pool.Query(ctx, `
		SELECT pm.role_code
		FROM project_memberships pm
		JOIN projects p ON p.id = pm.project_id
		WHERE p.key = $1 AND pm.member_id = $2`, projectKey, memberID)
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

// ---- Tasks ----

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
		return tx.QueryRow(ctx, `
			INSERT INTO tasks (project_id, number, title, description, acceptance_criteria,
			                   priority, type, created_by, position)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
			RETURNING id`,
			projectID, t.Number, t.Title, t.Description, t.AcceptanceCriteria,
			t.Priority, t.Type, t.CreatedBy.ID, float64(t.Number)).Scan(&t.ID)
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

// Tasks lists a project's tasks in order of number, starting after a number.
// An empty state means every state.
func (s *Store) Tasks(ctx context.Context, projectID uuid.UUID, state string, after int32, limit int) ([]Task, error) {
	rows, _ := s.pool.Query(ctx, selectTask+`
		WHERE t.project_id = $1 AND t.number > $2 AND ($3 = '' OR t.state::text = $3)
		ORDER BY t.number
		LIMIT $4`, projectID, after, state, limit)
	return pgx.CollectRows(rows, scanTask)
}

func notFound(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	return err
}

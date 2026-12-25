// Package store holds all of Tracker's SQL.
package store

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"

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
	// ErrNameTaken means that the project already has a label or milestone with
	// this name.
	ErrNameTaken = errors.New("name is taken")
	// ErrCycle means that two tasks would wait for each other.
	ErrCycle = errors.New("the tasks would wait for each other")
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
	// HasLeft means that they are not active, or not in the project any more.
	HasLeft bool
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

// ProjectMember is a person in a project, with all their roles there.
type ProjectMember struct {
	Person
	Roles []string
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
	if isTaken(err) {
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

// UpdateProject saves a project's details. Its lead becomes a mentor.
func (s *Store) UpdateProject(ctx context.Context, p Project) (Project, error) {
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
			UPDATE projects
			SET name = $2, description = $3, github_repo = $4, lead_id = $5, status = $6, updated_at = now()
			WHERE id = $1`, p.ID, p.Name, p.Description, p.GithubRepo, p.Lead.ID, p.Status)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `
			INSERT INTO project_memberships (project_id, member_id, role_code)
			VALUES ($1, $2, 'mentor')
			ON CONFLICT DO NOTHING`, p.ID, p.Lead.ID)
		return err
	})
	if err != nil {
		return Project{}, err
	}
	return s.Project(ctx, p.Key)
}

// AddProjectMember gives a member a role. Doing it twice changes nothing.
func (s *Store) AddProjectMember(ctx context.Context, projectID, memberID uuid.UUID, role string) error {
	_, err := s.pool.Exec(ctx, `
		INSERT INTO project_memberships (project_id, member_id, role_code)
		VALUES ($1, $2, $3)
		ON CONFLICT DO NOTHING`, projectID, memberID, role)
	return err
}

// RemoveProjectMember takes a role away from a member.
func (s *Store) RemoveProjectMember(ctx context.Context, projectID, memberID uuid.UUID, role string) error {
	removed, err := s.pool.Exec(ctx, `
		DELETE FROM project_memberships
		WHERE project_id = $1 AND member_id = $2 AND role_code = $3`, projectID, memberID, role)
	return oneRow(removed, err)
}

// ProjectMembers lists everyone in a project.
func (s *Store) ProjectMembers(ctx context.Context, projectID uuid.UUID) ([]ProjectMember, error) {
	rows, _ := s.pool.Query(ctx, `
		SELECT pm.member_id, COALESCE(m.name, ''), m.avatar_url, COALESCE(m.status <> 'active', false),
		       array_agg(pm.role_code::text ORDER BY pm.role_code)
		FROM project_memberships pm
		LEFT JOIN member_cache m ON m.member_id = pm.member_id
		WHERE pm.project_id = $1
		GROUP BY pm.member_id, m.name, m.avatar_url, m.status
		ORDER BY m.name, pm.member_id`, projectID)
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (ProjectMember, error) {
		var m ProjectMember
		err := row.Scan(&m.ID, &m.Name, &m.AvatarURL, &m.HasLeft, &m.Roles)
		return m, err
	})
}

// PersonProject is a project that someone is in, with their roles there.
type PersonProject struct {
	Key   string
	Name  string
	Roles []string
}

// SharedProjects lists the active projects of one member that another member
// may see: the ones that both are in.
func (s *Store) SharedProjects(
	ctx context.Context, memberID, viewerID uuid.UUID, seesEverything bool,
) ([]PersonProject, error) {
	rows, _ := s.pool.Query(ctx, `
		SELECT p.key, p.name, array_agg(pm.role_code::text ORDER BY pm.role_code)
		FROM project_memberships pm
		JOIN projects p ON p.id = pm.project_id
		WHERE pm.member_id = $1 AND p.status = 'active'
		  AND ($3 OR p.id IN (SELECT project_id FROM project_memberships WHERE member_id = $2))
		GROUP BY p.id
		ORDER BY p.key`, memberID, viewerID, seesEverything)
	return pgx.CollectRows(rows, pgx.RowToStructByPos[PersonProject])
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

// isTaken recognizes the error for a value that must be unique but is not.
func isTaken(err error) bool {
	const uniqueViolation = "23505"
	pgErr, ok := errors.AsType[*pgconn.PgError](err)
	return ok && pgErr.Code == uniqueViolation
}

// oneRow turns "nothing matched" into ErrNotFound.
func oneRow(result pgconn.CommandTag, err error) error {
	if err == nil && result.RowsAffected() == 0 {
		return ErrNotFound
	}
	return err
}

func notFound(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	return err
}

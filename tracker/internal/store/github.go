package store

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// PullRequest is one pull request on GitHub.
type PullRequest struct {
	Repo   string // owner/repo, in small letters
	Number int32
	Title  string
	URL    string
	Branch string
	Author string // GitHub name
	State  string
	Checks []Check

	// Only used while saving.
	NodeID         string
	InstallationID int64
	HeadSHA        string
	ChangedAt      time.Time
	ChangedBy      string // GitHub name of whoever caused the event
}

// Check is the result of one GitHub Actions workflow.
type Check struct {
	Name  string
	State string
	URL   string

	// Only used while saving.
	Repo       string
	HeadSHA    string
	WorkflowID int64
	RunID      int64
	Attempt    int32
}

// Review is what somebody wrote about a pull request on GitHub.
type Review struct {
	Repo    string
	Number  int32
	Author  string // GitHub name
	Verdict string // approved, changes_requested or commented
	Text    string
	URL     string
}

// TaskName is a task key that was found in a text, e.g. CHK and 142.
type TaskName struct {
	ProjectKey string
	Number     int32
}

const pullRequestsOfTask = `
	COALESCE((
	    SELECT json_agg(json_build_object(
	        'Number', pr.number, 'Title', pr.title, 'URL', pr.url, 'Branch', pr.branch,
	        'Author', pr.author, 'State', pr.state,
	        'Checks', (SELECT json_agg(json_build_object('Name', ch.name, 'State', ch.state, 'URL', ch.url)
	                                   ORDER BY ch.name)
	                   FROM github_checks ch WHERE ch.repo = pr.repo AND ch.head_sha = pr.head_sha
	                     AND ch.state <> 'skipped'))
	        ORDER BY pr.changed_at DESC)
	    FROM pull_requests pr WHERE pr.task_id = t.id), '[]')`

// once runs work only if this delivery has not been handled before.
func (s *Store) once(ctx context.Context, deliveryID string, work func(pgx.Tx) error) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		added, err := tx.Exec(ctx, `
			INSERT INTO github_deliveries (delivery_id) VALUES ($1) ON CONFLICT DO NOTHING`, deliveryID)
		if err != nil || added.RowsAffected() == 0 {
			return err
		}
		return work(tx)
	})
}

// SavePullRequest links a pull request to the first of these tasks that exists in
// a project with this repository, and writes what is new into the timeline.
func (s *Store) SavePullRequest(ctx context.Context, deliveryID string, pr PullRequest, names []TaskName) error {
	return s.once(ctx, deliveryID, func(tx pgx.Tx) error {
		// Two messages about a new pull request wait for each other here.
		_, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtext($1), $2)", pr.Repo, pr.Number)
		if err != nil {
			return err
		}
		var oldTask uuid.UUID
		var oldState string
		var changedAt time.Time
		err = tx.QueryRow(ctx, `
			SELECT task_id, state, changed_at FROM pull_requests WHERE repo = $1 AND number = $2`,
			pr.Repo, pr.Number).Scan(&oldTask, &oldState, &changedAt)
		known := err == nil
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if known && changedAt.After(pr.ChangedAt) {
			return nil // an old message that arrived late
		}
		taskID, taskState, err := findNamedTask(ctx, tx, pr.Repo, names)
		if err != nil {
			return err
		}
		if taskID == uuid.Nil {
			if !known {
				return nil // not about any of our tasks
			}
			taskID = oldTask
		}

		_, err = tx.Exec(ctx, `
			INSERT INTO pull_requests (task_id, repo, number, node_id, installation_id, title, url,
			                           branch, author, head_sha, state, changed_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
			ON CONFLICT (repo, number) DO UPDATE SET
			    task_id = excluded.task_id, node_id = excluded.node_id,
			    installation_id = excluded.installation_id, title = excluded.title,
			    url = excluded.url, branch = excluded.branch, head_sha = excluded.head_sha,
			    state = excluded.state, changed_at = excluded.changed_at`,
			taskID, pr.Repo, pr.Number, pr.NodeID, pr.InstallationID, pr.Title, pr.URL,
			pr.Branch, pr.Author, pr.HeadSHA, pr.State, pr.ChangedAt)
		if err != nil {
			return err
		}

		if !known || taskID != oldTask {
			if err := wantBrief(ctx, tx, taskID); err != nil {
				return err
			}
			if taskState == "in_review" {
				if err := wantReady(ctx, tx, taskID); err != nil {
					return err
				}
			}
			return addActivity(ctx, tx, taskID, uuid.Nil, pullRequestChange("pull_request_opened", pr.Author, pr))
		}
		change := ""
		switch {
		case oldState == pr.State:
			return nil
		case pr.State == "merged":
			change = "pull_request_merged"
		case pr.State == "closed":
			change = "pull_request_closed"
		case oldState == "closed":
			change = "pull_request_reopened"
		case pr.State == "open":
			change = "pull_request_ready"
		default:
			return nil // back to a draft
		}
		return addActivity(ctx, tx, taskID, uuid.Nil, pullRequestChange(change, pr.ChangedBy, pr))
	})
}

func pullRequestChange(changeType, by string, pr PullRequest) Change {
	return Change{Type: changeType, Link: pr.URL, Data: map[string]string{
		"number": strconv.Itoa(int(pr.Number)), "title": pr.Title, "by": by,
	}}
}

// findNamedTask returns uuid.Nil if there is no such task. The repository must be
// the project's own, so nobody can write into our timelines from somewhere else.
func findNamedTask(ctx context.Context, tx pgx.Tx, repo string, names []TaskName) (uuid.UUID, string, error) {
	for _, name := range names {
		var id uuid.UUID
		var state string
		err := tx.QueryRow(ctx, `
			SELECT t.id, t.state FROM tasks t JOIN projects p ON p.id = t.project_id
			WHERE p.key = $1 AND t.number = $2 AND lower(p.github_repo) = $3 AND p.status = 'active'`,
			name.ProjectKey, name.Number, repo).Scan(&id, &state)
		if !errors.Is(err, pgx.ErrNoRows) {
			return id, state, err
		}
	}
	return uuid.Nil, "", nil
}

// SaveCheck saves the result of a workflow. Finished ones appear in the timeline,
// and the developer hears about a failure.
func (s *Store) SaveCheck(ctx context.Context, deliveryID string, c Check) error {
	return s.once(ctx, deliveryID, func(tx pgx.Tx) error {
		// Messages can arrive in the wrong order. A newer run wins, and a result
		// is never replaced by "running".
		saved, err := tx.Exec(ctx, `
			INSERT INTO github_checks AS old (repo, head_sha, workflow_id, name, run_id, attempt, state, url)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
			ON CONFLICT (repo, head_sha, workflow_id) DO UPDATE SET
			    name = excluded.name, run_id = excluded.run_id, attempt = excluded.attempt,
			    state = excluded.state, url = excluded.url
			WHERE (old.run_id, old.attempt) < (excluded.run_id, excluded.attempt)
			   OR ((old.run_id, old.attempt) = (excluded.run_id, excluded.attempt)
			       AND old.state = 'running' AND excluded.state <> 'running')`,
			c.Repo, c.HeadSHA, c.WorkflowID, c.Name, c.RunID, c.Attempt, c.State, c.URL)
		if err != nil || saved.RowsAffected() == 0 {
			return err
		}
		if c.State != "passed" && c.State != "failed" {
			return nil
		}
		rows, _ := tx.Query(ctx, `
			SELECT pr.task_id, pr.number, t.assignee_id
			FROM pull_requests pr JOIN tasks t ON t.id = pr.task_id
			WHERE pr.repo = $1 AND pr.head_sha = $2`, c.Repo, c.HeadSHA)
		type affected struct {
			TaskID   uuid.UUID
			Number   int32
			Assignee *uuid.UUID
		}
		list, err := pgx.CollectRows(rows, pgx.RowToStructByPos[affected])
		if err != nil {
			return err
		}
		for _, a := range list {
			change := Change{Type: "ci_" + c.State, Link: c.URL, Data: map[string]string{
				"number": strconv.Itoa(int(a.Number)), "name": c.Name,
			}}
			if c.State == "failed" && a.Assignee != nil {
				change.Notify = []Notice{{MemberID: *a.Assignee, Type: change.Type, Text: c.Name}}
			}
			if err := addActivity(ctx, tx, a.TaskID, uuid.Nil, change); err != nil {
				return err
			}
		}
		return nil
	})
}

// SaveReview writes a review from GitHub into the task's timeline and tells the
// developer. It never changes the task: people approve in Forge.
func (s *Store) SaveReview(ctx context.Context, deliveryID string, r Review) error {
	return s.once(ctx, deliveryID, func(tx pgx.Tx) error {
		var taskID uuid.UUID
		var title string
		var assignee *uuid.UUID
		err := tx.QueryRow(ctx, `
			SELECT pr.task_id, pr.title, t.assignee_id
			FROM pull_requests pr JOIN tasks t ON t.id = pr.task_id
			WHERE pr.repo = $1 AND pr.number = $2`, r.Repo, r.Number).Scan(&taskID, &title, &assignee)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		change := Change{Type: "github_review", Link: r.URL, Data: map[string]string{
			"number": strconv.Itoa(int(r.Number)), "title": title, "by": r.Author, "verdict": r.Verdict,
		}}
		if r.Text != "" {
			change.Data["note"] = r.Text
		}
		if assignee != nil {
			// The AI review is long. Its first sentences are enough for the inbox.
			text, _, _ := strings.Cut(strings.TrimPrefix(r.Text, "## AI review\n\n"), "\n\n")
			change.Notify = []Notice{{MemberID: *assignee, Type: change.Type, Text: text}}
		}
		return addActivity(ctx, tx, taskID, uuid.Nil, change)
	})
}

// wantReady notes that GitHub should mark the task's drafts as ready for review.
// Like Identity's outbox: we write the wish down together with the change, and
// the work is done afterwards. So it is not lost if GitHub does not answer now.
func wantReady(ctx context.Context, tx pgx.Tx, taskID uuid.UUID) error {
	_, err := tx.Exec(ctx, `
		UPDATE pull_requests SET ready_wanted_at = now()
		WHERE task_id = $1 AND state = 'draft'`, taskID)
	return err
}

// wantBrief notes that the comment with the acceptance criteria should be written,
// or brought up to date, below the task's pull requests.
func wantBrief(ctx context.Context, tx pgx.Tx, taskID uuid.UUID) error {
	_, err := tx.Exec(ctx, `
		UPDATE pull_requests SET brief_wanted_at = now()
		WHERE task_id = $1 AND state IN ('draft', 'open')`, taskID)
	return err
}

// WaitingBrief is a pull request that needs this comment.
type WaitingBrief struct {
	ID             uuid.UUID
	Repo           string
	Number         int32
	InstallationID int64
	Comment        *int64 // GitHub's ID, if we have written it before
	WantedAt       time.Time
	TaskKey        string
	Title          string
	Criteria       string
}

// WaitingBriefs lists them, the oldest wish first.
func (s *Store) WaitingBriefs(ctx context.Context) ([]WaitingBrief, error) {
	rows, _ := s.pool.Query(ctx, `
		SELECT pr.id, pr.repo, pr.number, pr.installation_id, pr.brief_comment, pr.brief_wanted_at,
		       p.key || '-' || t.number, t.title, t.acceptance_criteria
		FROM pull_requests pr
		JOIN tasks t ON t.id = pr.task_id
		JOIN projects p ON p.id = t.project_id
		WHERE pr.brief_wanted_at IS NOT NULL ORDER BY pr.brief_wanted_at LIMIT 20`)
	return pgx.CollectRows(rows, pgx.RowToStructByPos[WaitingBrief])
}

// BriefHandled ends the wish, unless the task has changed again in the meantime.
func (s *Store) BriefHandled(ctx context.Context, b WaitingBrief, comment *int64) error {
	_, err := s.pool.Exec(ctx, `
		UPDATE pull_requests
		SET brief_comment = $2, brief_wanted_at = NULLIF(brief_wanted_at, $3) WHERE id = $1`,
		b.ID, comment, b.WantedAt)
	return err
}

// WaitingDraft is a pull request that GitHub should mark as ready.
type WaitingDraft struct {
	ID             uuid.UUID
	Repo           string
	Number         int32
	NodeID         string
	InstallationID int64
}

// WaitingDrafts lists them, the oldest wish first. It drops wishes that have
// become pointless, because somebody did it on GitHub or took the task back.
func (s *Store) WaitingDrafts(ctx context.Context) ([]WaitingDraft, error) {
	_, err := s.pool.Exec(ctx, `
		UPDATE pull_requests pr SET ready_wanted_at = NULL
		FROM tasks t
		WHERE t.id = pr.task_id AND pr.ready_wanted_at IS NOT NULL
		  AND (pr.state <> 'draft' OR t.state <> 'in_review')`)
	if err != nil {
		return nil, err
	}
	rows, _ := s.pool.Query(ctx, `
		SELECT id, repo, number, node_id, installation_id
		FROM pull_requests WHERE ready_wanted_at IS NOT NULL ORDER BY ready_wanted_at LIMIT 20`)
	return pgx.CollectRows(rows, pgx.RowToStructByPos[WaitingDraft])
}

// DraftHandled ends the wish. The new state itself comes from GitHub, as an event.
func (s *Store) DraftHandled(ctx context.Context, id uuid.UUID) error {
	_, err := s.pool.Exec(ctx, "UPDATE pull_requests SET ready_wanted_at = NULL WHERE id = $1", id)
	return err
}

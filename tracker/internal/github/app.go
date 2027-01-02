package github

import (
	"bytes"
	"cmp"
	"context"
	"crypto/rsa"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"forge/tracker/internal/store"
)

// App is our GitHub App. It proves who it is with a private key, like Identity
// does with its tokens, and gets a password from GitHub that lasts an hour.
type App struct {
	id     string
	key    *rsa.PrivateKey
	api    string
	http   *http.Client
	tokens map[int64]installationToken
}

type installationToken struct {
	Token     string    `json:"token"`
	ExpiresAt time.Time `json:"expires_at"`
}

// NewApp reads the settings. It returns nil if there is no GitHub App yet.
func NewApp() (*App, error) {
	id := os.Getenv("GITHUB_APP_ID")
	if id == "" {
		return nil, nil
	}
	path := cmp.Or(os.Getenv("GITHUB_APP_KEY_FILE"), filepath.Join("..", "deploy", "keys", "github-app.pem"))
	pem, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("cannot read the key of the GitHub App: %w", err)
	}
	key, err := jwt.ParseRSAPrivateKeyFromPEM(pem)
	if err != nil {
		return nil, fmt.Errorf("%s is not a private key: %w", path, err)
	}
	return &App{
		id: id, key: key,
		api:    strings.TrimSuffix(cmp.Or(os.Getenv("GITHUB_API_URL"), "https://api.github.com"), "/"),
		http:   &http.Client{Timeout: 15 * time.Second},
		tokens: map[int64]installationToken{},
	}, nil
}

// errRefused means that trying again would not help.
var errRefused = errors.New("GitHub refused")

// briefMark is how the AI review finds our comment. Keep it the same as in
// ai/forge_agents/review.py.
const briefMark = "<!-- forge:task -->"

// WriteBrief writes the task's acceptance criteria below the pull request, or
// brings our comment up to date. It returns GitHub's ID of the comment.
func (a *App) WriteBrief(ctx context.Context, b store.WaitingBrief) (int64, error) {
	token, err := a.token(ctx, b.InstallationID)
	if err != nil {
		return 0, err
	}
	criteria := strings.TrimSpace(b.Criteria)
	if criteria == "" {
		criteria = "*Nobody has written any yet.*"
	}
	body := map[string]string{"body": fmt.Sprintf(
		"%s\n### %s: %s\n\n**Acceptance criteria**\n\n%s\n\n*From IMG Forge. It changes with the task.*",
		briefMark, b.TaskKey, b.Title, criteria)}

	var saved struct {
		ID int64 `json:"id"`
	}
	if b.Comment != nil {
		path := fmt.Sprintf("/repos/%s/issues/comments/%d", b.Repo, *b.Comment)
		err := a.send(ctx, http.MethodPatch, path, token, body, &saved)
		if !errors.Is(err, errRefused) {
			return saved.ID, err
		}
		// Somebody deleted it, so write a new one.
	}
	path := fmt.Sprintf("/repos/%s/issues/%d/comments", b.Repo, b.Number)
	err = a.post(ctx, path, token, body, &saved)
	return saved.ID, err
}

// MarkReady does what the button "Ready for review" does. Our App cannot approve
// or merge: there is no function for that here.
func (a *App) MarkReady(ctx context.Context, draft store.WaitingDraft) error {
	token, err := a.token(ctx, draft.InstallationID)
	if err != nil {
		return err
	}
	var answer struct {
		Errors []struct {
			Message string `json:"message"`
		} `json:"errors"`
	}
	err = a.post(ctx, "/graphql", token, map[string]any{
		"query": `mutation ($id: ID!) {
			markPullRequestReadyForReview(input: {pullRequestId: $id}) { pullRequest { isDraft } }
		}`,
		"variables": map[string]string{"id": draft.NodeID},
	}, &answer)
	if err != nil {
		return err
	}
	if len(answer.Errors) > 0 {
		return fmt.Errorf("%w: %s", errRefused, answer.Errors[0].Message)
	}
	return nil
}

// token returns a password for the repositories of one installation.
func (a *App) token(ctx context.Context, installation int64) (string, error) {
	if known := a.tokens[installation]; time.Until(known.ExpiresAt) > time.Minute {
		return known.Token, nil
	}
	now := time.Now()
	proof, err := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.RegisteredClaims{
		Issuer:    a.id,
		IssuedAt:  jwt.NewNumericDate(now.Add(-time.Minute)), // our clocks may differ a little
		ExpiresAt: jwt.NewNumericDate(now.Add(9 * time.Minute)),
	}).SignedString(a.key)
	if err != nil {
		return "", err
	}
	var fresh installationToken
	path := "/app/installations/" + strconv.FormatInt(installation, 10) + "/access_tokens"
	if err := a.post(ctx, path, proof, nil, &fresh); err != nil {
		return "", err
	}
	a.tokens[installation] = fresh
	return fresh.Token, nil
}

func (a *App) post(ctx context.Context, path, token string, body, answer any) error {
	return a.send(ctx, http.MethodPost, path, token, body, answer)
}

func (a *App) send(ctx context.Context, method, path, token string, body, answer any) error {
	var content bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&content).Encode(body); err != nil {
			return err
		}
	}
	request, err := http.NewRequestWithContext(ctx, method, a.api+path, &content)
	if err != nil {
		return err
	}
	request.Header.Set("Accept", "application/vnd.github+json")
	request.Header.Set("Authorization", "Bearer "+token)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("User-Agent", "img-forge")
	response, err := a.http.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	text, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return err
	}
	if response.StatusCode >= 300 {
		err := fmt.Errorf("%s: %s: %.200s", path, response.Status, text)
		tooMany := response.StatusCode == http.StatusTooManyRequests ||
			response.Header.Get("X-RateLimit-Remaining") == "0" || response.Header.Get("Retry-After") != ""
		if response.StatusCode < 500 && !tooMany {
			return fmt.Errorf("%w: %w", errRefused, err)
		}
		return err
	}
	return json.Unmarshal(text, answer)
}

const (
	pause     = 3 * time.Second
	longPause = 30 * time.Second // after GitHub did not answer
)

// Work does what waits for GitHub, until ctx ends. It runs next to the server.
func (a *App) Work(ctx context.Context, db *store.Store) {
	for {
		wait := pause
		if err := a.workOnce(ctx, db); err != nil && ctx.Err() == nil {
			slog.Warn("cannot reach GitHub now, trying again soon", "error", err)
			wait = longPause
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}

func (a *App) workOnce(ctx context.Context, db *store.Store) error {
	// First the acceptance criteria, because the review starts when a draft is ready.
	briefs, err := db.WaitingBriefs(ctx)
	if err != nil {
		return err
	}
	for _, brief := range briefs {
		comment := brief.Comment
		id, err := a.WriteBrief(ctx, brief)
		switch {
		case errors.Is(err, errRefused):
			slog.Error("could not write the acceptance criteria", "repo", brief.Repo, "number", brief.Number, "error", err)
		case err != nil:
			return err
		default:
			comment = &id
			slog.Info("wrote the acceptance criteria", "repo", brief.Repo, "number", brief.Number)
		}
		if err := db.BriefHandled(ctx, brief, comment); err != nil {
			return err
		}
	}
	drafts, err := db.WaitingDrafts(ctx)
	if err != nil {
		return err
	}
	for _, draft := range drafts {
		err := a.MarkReady(ctx, draft)
		switch {
		case errors.Is(err, errRefused):
			slog.Error("could not mark a pull request as ready", "repo", draft.Repo, "number", draft.Number, "error", err)
		case err != nil:
			return err
		default:
			slog.Info("marked a pull request as ready", "repo", draft.Repo, "number", draft.Number)
		}
		if err := db.DraftHandled(ctx, draft.ID); err != nil {
			return err
		}
	}
	return nil
}

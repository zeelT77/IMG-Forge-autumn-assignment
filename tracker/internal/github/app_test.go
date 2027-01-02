package github

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"forge/tracker/internal/store"
)

// pretendGitHub answers like GitHub, and counts what it was asked.
type pretendGitHub struct {
	key       *rsa.PrivateKey
	tokens    int
	marked    []string
	comments  []string // "POST 1: text", with the ID of the comment
	answer    string   // to the GraphQL request
	status    int
	expiresIn time.Duration
	deleted   bool // somebody removed our comment
}

func (g *pretendGitHub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	token := r.Header.Get("Authorization")[len("Bearer "):]
	switch r.URL.Path {
	case "/app/installations/77/access_tokens":
		var claims jwt.RegisteredClaims
		_, err := jwt.ParseWithClaims(token, &claims, func(*jwt.Token) (any, error) { return &g.key.PublicKey, nil },
			jwt.WithValidMethods([]string{"RS256"}), jwt.WithIssuer("4242"), jwt.WithExpirationRequired())
		if err != nil || time.Until(claims.ExpiresAt.Time) > 10*time.Minute {
			http.Error(w, "bad proof", http.StatusUnauthorized)
			return
		}
		g.tokens++
		w.WriteHeader(http.StatusCreated)
		fmt.Fprintf(w, `{"token":"secret-%d","expires_at":%q}`, g.tokens, time.Now().Add(g.expiresIn).Format(time.RFC3339))
	case "/graphql":
		var body struct {
			Variables struct{ ID string } `json:"variables"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		if token != fmt.Sprintf("secret-%d", g.tokens) {
			http.Error(w, "bad token", http.StatusUnauthorized)
			return
		}
		g.marked = append(g.marked, body.Variables.ID)
		w.WriteHeader(g.status)
		fmt.Fprint(w, g.answer)
	case "/repos/img/chakra/issues/12/comments", "/repos/img/chakra/issues/comments/1":
		var body struct{ Body string }
		_ = json.NewDecoder(r.Body).Decode(&body)
		if r.Method == http.MethodPatch && g.deleted {
			http.NotFound(w, r)
			return
		}
		g.comments = append(g.comments, r.Method+" "+body.Body)
		fmt.Fprint(w, `{"id":1}`)
	default:
		http.NotFound(w, r)
	}
}

func setup(t *testing.T) (*App, *pretendGitHub) {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "app.pem")
	block := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)})
	if err := os.WriteFile(path, block, 0o600); err != nil {
		t.Fatal(err)
	}
	github := &pretendGitHub{key: key, answer: `{"data":{}}`, status: http.StatusOK, expiresIn: time.Hour}
	server := httptest.NewServer(github)
	t.Cleanup(server.Close)
	t.Setenv("GITHUB_APP_ID", "4242")
	t.Setenv("GITHUB_APP_KEY_FILE", path)
	t.Setenv("GITHUB_API_URL", server.URL)
	app, err := NewApp()
	if err != nil {
		t.Fatal(err)
	}
	return app, github
}

var draft = store.WaitingDraft{Repo: "img/chakra", Number: 12, NodeID: "PR_abc", InstallationID: 77}

func TestMarkReady(t *testing.T) {
	app, github := setup(t)
	for range 2 {
		if err := app.MarkReady(context.Background(), draft); err != nil {
			t.Fatal(err)
		}
	}
	if len(github.marked) != 2 || github.marked[0] != "PR_abc" {
		t.Errorf("marked %v", github.marked)
	}
	if github.tokens != 1 {
		t.Errorf("asked for %d tokens, want 1 because it is still valid", github.tokens)
	}
}

func TestWriteBrief(t *testing.T) {
	app, github := setup(t)
	brief := store.WaitingBrief{
		Repo: "img/chakra", Number: 12, InstallationID: 77, TaskKey: "CHK-1", Title: "Dark mode", Criteria: "- A switch",
	}
	write := func(want string) {
		t.Helper()
		id, err := app.WriteBrief(context.Background(), brief)
		if err != nil || id != 1 {
			t.Fatalf("got %d, %v", id, err)
		}
		if last := github.comments[len(github.comments)-1]; !strings.HasPrefix(last, want+" "+briefMark) ||
			!strings.Contains(last, "### CHK-1: Dark mode") || !strings.Contains(last, "- A switch") {
			t.Errorf("sent %q", last)
		}
		brief.Comment = &id
	}
	write("POST")
	write("PATCH")
	github.deleted = true
	write("POST")
}

func TestAnOldTokenIsReplaced(t *testing.T) {
	app, github := setup(t)
	github.expiresIn = 30 * time.Second
	for range 2 {
		if err := app.MarkReady(context.Background(), draft); err != nil {
			t.Fatal(err)
		}
	}
	if github.tokens != 2 {
		t.Errorf("asked for %d tokens, want 2", github.tokens)
	}
}

func TestWhichErrorsAreWorthAnotherTry(t *testing.T) {
	app, github := setup(t)
	for _, test := range []struct {
		status  int
		answer  string
		refused bool
	}{
		{http.StatusOK, `{"errors":[{"message":"Resource not accessible by integration"}]}`, true},
		{http.StatusForbidden, `{}`, true},
		{http.StatusBadGateway, `oops`, false},
		{http.StatusTooManyRequests, `{}`, false},
	} {
		github.status, github.answer = test.status, test.answer
		err := app.MarkReady(context.Background(), draft)
		if err == nil || errors.Is(err, errRefused) != test.refused {
			t.Errorf("%d %s: got %v, want refused = %v", test.status, test.answer, err, test.refused)
		}
	}
}

func TestWithoutAnApp(t *testing.T) {
	t.Setenv("GITHUB_APP_ID", "")
	if app, err := NewApp(); app != nil || err != nil {
		t.Errorf("got %v, %v, want nothing", app, err)
	}
}

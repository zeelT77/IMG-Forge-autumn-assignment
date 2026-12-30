// Connects Forge to GitHub. Run it once from tracker/:  go run ./cmd/github-setup
//
// It opens a page with one button. GitHub then makes a GitHub App with exactly the
// rights we need, and gives us its keys. They are saved in deploy/, where git
// ignores them.
package main

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"html/template"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
)

const (
	address = "127.0.0.1:8090"
	envFile = "../deploy/.env"
	keyFile = "../deploy/keys/github-app.pem"
	newApp  = "https://github.com/settings/apps/new"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "setup stopped:", err)
		os.Exit(1)
	}
}

func run() error {
	env, err := os.ReadFile(envFile)
	if err != nil {
		return fmt.Errorf("run this from the folder tracker/: %w", err)
	}
	if valueOf(env, "GITHUB_APP_ID") != "" {
		return fmt.Errorf("a GitHub App is set up already. To make a new one, "+
			"remove the lines that begin with GITHUB_ from %s first", envFile)
	}

	// GitHub cannot reach a computer at home. So it sends its messages to a public
	// address, and "npm run github" in gateway/ picks them up there.
	public := os.Getenv("GITHUB_WEBHOOK_URL")
	if public == "" {
		if public, err = newChannel(); err != nil {
			return fmt.Errorf("smee.io did not answer, try again later: %w", err)
		}
	}

	state := rand.Text()
	manifest, err := json.Marshal(map[string]any{
		"name":            "IMG Forge " + strings.ToLower(rand.Text()[:6]), // must be unique on GitHub
		"url":             cmp.Or(os.Getenv("FORGE_URL"), "https://github.com"),
		"description":     "Links pull requests to tasks in IMG Forge.",
		"public":          false,
		"redirect_url":    "http://" + address + "/created",
		"hook_attributes": map[string]any{"url": public, "active": true},
		"default_events":  []string{"pull_request", "pull_request_review", "workflow_run"},
		"default_permissions": map[string]string{
			"actions":       "read",  // test results
			"pull_requests": "write", // mark as ready
			"contents":      "write", // GitHub wants this too before it marks one as ready
		},
	})
	if err != nil {
		return err
	}

	done := make(chan error, 1)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, _ *http.Request) {
		_ = startPage.Execute(w, map[string]string{"Action": newApp + "?state=" + state, "Manifest": string(manifest)})
	})
	mux.HandleFunc("GET /created", func(w http.ResponseWriter, r *http.Request) {
		if r.FormValue("state") != state {
			http.Error(w, "This did not come from the page that we opened.", http.StatusBadRequest)
			return
		}
		app, err := fetchApp(r.Context(), r.FormValue("code"))
		if err == nil {
			err = save(env, app, public)
		}
		if err != nil {
			http.Error(w, "That did not work: "+err.Error(), http.StatusBadGateway)
			done <- err
			return
		}
		http.Redirect(w, r, app.URL+"/installations/new", http.StatusSeeOther)
		done <- nil
	})
	server := &http.Server{Addr: address, Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	go func() {
		if err := server.ListenAndServe(); err != http.ErrServerClosed {
			done <- err
		}
	}()

	page := "http://" + address
	fmt.Println("Open this page if it does not open by itself:", page)
	openBrowser(page)
	if err := <-done; err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_ = server.Shutdown(ctx) // lets the browser get its last answer

	fmt.Println(`
The GitHub App is ready, and its keys are saved in deploy/.

  1. In the browser, choose the repository and click Install.
  2. In Forge, write the repository into the project's settings, as owner/name.
  3. Start Forge again. In deploy/:   docker compose up -d --wait
     Or without Docker, two terminals:
       in tracker/:                   go run ./cmd/tracker
       in gateway/:                   npm run github`)
	return nil
}

type githubApp struct {
	ID            int64  `json:"id"`
	URL           string `json:"html_url"`
	Key           string `json:"pem"`
	WebhookSecret string `json:"webhook_secret"`
}

var codePattern = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)

// fetchApp exchanges the code from the browser for the App's keys. It works once.
func fetchApp(ctx context.Context, code string) (githubApp, error) {
	var app githubApp
	if !codePattern.MatchString(code) {
		return app, fmt.Errorf("GitHub sent no code")
	}
	api := cmp.Or(os.Getenv("GITHUB_API_URL"), "https://api.github.com")
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, api+"/app-manifests/"+code+"/conversions", nil)
	if err != nil {
		return app, err
	}
	request.Header.Set("Accept", "application/vnd.github+json")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return app, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusCreated {
		return app, fmt.Errorf("GitHub answered %s", response.Status)
	}
	if err := json.NewDecoder(response.Body).Decode(&app); err != nil {
		return app, err
	}
	if app.ID == 0 || app.Key == "" || app.WebhookSecret == "" {
		return app, fmt.Errorf("GitHub's answer is not complete")
	}
	return app, nil
}

func save(env []byte, app githubApp, public string) error {
	if err := os.WriteFile(filepath.FromSlash(keyFile), []byte(app.Key), 0o600); err != nil {
		return err
	}
	text := strings.TrimRight(string(env), "\r\n") + fmt.Sprintf(`

# GitHub App, made by tracker/cmd/github-setup
GITHUB_APP_ID=%d
GITHUB_WEBHOOK_SECRET=%s
GITHUB_WEBHOOK_URL=%s
# Also starts the tunnel to GitHub with "docker compose up".
COMPOSE_PROFILES=github
`, app.ID, app.WebhookSecret, public)
	return os.WriteFile(filepath.FromSlash(envFile), []byte(text), 0o600)
}

func valueOf(env []byte, name string) string {
	for line := range strings.Lines(string(env)) {
		if value, ok := strings.CutPrefix(strings.TrimSpace(line), name+"="); ok {
			return value
		}
	}
	return ""
}

// newChannel gets an address of our own at smee.io, GitHub's helper for developers.
func newChannel() (string, error) {
	client := &http.Client{
		Timeout:       15 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	response, err := client.Get("https://smee.io/new")
	if err != nil {
		return "", err
	}
	defer response.Body.Close()
	location, err := response.Location()
	if err != nil {
		return "", fmt.Errorf("it answered %s", response.Status)
	}
	return location.String(), nil
}

func openBrowser(page string) {
	name, args := "xdg-open", []string{page}
	switch runtime.GOOS {
	case "windows":
		name, args = "rundll32", []string{"url.dll,FileProtocolHandler", page}
	case "darwin":
		name = "open"
	}
	_ = exec.Command(name, args...).Start() // the address is printed anyway
}

var startPage = template.Must(template.New("").Parse(`<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Connect Forge to GitHub</title>
<style>
  body { font: 18px/1.6 system-ui, sans-serif; max-width: 34em; margin: 12vh auto; padding: 0 1.5em; color: #1b2440 }
  button { font: 600 18px system-ui, sans-serif; padding: .7em 1.3em; border: 0; border-radius: 10px; background: #2f5bd0; color: #fff; cursor: pointer }
</style>
<h1>Connect Forge to GitHub</h1>
<p>The button opens GitHub. There you click <b>Create GitHub App</b>. After that, GitHub asks for the repository. Choose only the one that belongs to your project.</p>
<ul>
  <li>Forge can see pull requests, reviews and test results.</li>
  <li>Forge can mark a pull request as ready for review.</li>
  <li>GitHub also lets the App write code, because it demands that right for marking. Forge never uses it.</li>
</ul>
<form action="{{.Action}}" method="post">
  <input type="hidden" name="manifest" value="{{.Manifest}}">
  <button>Continue on GitHub</button>
</form>
</html>`))

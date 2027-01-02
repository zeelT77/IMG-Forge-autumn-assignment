// Package github talks with GitHub in both directions: event.go reads what GitHub
// sends us, and app.go asks GitHub to do something.
package github

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"regexp"
	"strconv"
	"strings"
	"time"

	"forge/tracker/internal/store"
)

const maxReviewLength = 2500

// SignedBy says whether the body was signed with our secret, which only GitHub and
// we know. Anybody can send something to a public address, but not sign it.
func SignedBy(secret, signature string, body []byte) bool {
	sent, err := hex.DecodeString(strings.TrimPrefix(signature, "sha256="))
	if err != nil || secret == "" {
		return false
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(body)
	return hmac.Equal(sent, mac.Sum(nil)) // takes the same time for every wrong guess
}

// Event is one message from GitHub. At most one field is set, and none if the
// message is about something that we do not need.
type Event struct {
	PullRequest *store.PullRequest
	Check       *store.Check
	Review      *store.Review
}

// Parse reads the parts of a message that we need.
func Parse(name string, body []byte) (Event, error) {
	var message struct {
		Action     string `json:"action"`
		Repository struct {
			FullName string `json:"full_name"`
		} `json:"repository"`
		Installation struct {
			ID int64 `json:"id"`
		} `json:"installation"`
		Sender      user         `json:"sender"`
		PullRequest *pullRequest `json:"pull_request"`
		Review      *review      `json:"review"`
		WorkflowRun *workflowRun `json:"workflow_run"`
	}
	if err := json.Unmarshal(body, &message); err != nil {
		return Event{}, err
	}
	repo := strings.ToLower(message.Repository.FullName)

	switch {
	case name == "pull_request" && message.PullRequest != nil:
		pr := message.PullRequest
		return Event{PullRequest: &store.PullRequest{
			Repo: repo, Number: pr.Number, Title: pr.Title, URL: pr.URL, Branch: pr.Head.Ref,
			Author: pr.User.Login, State: pr.state(), NodeID: pr.NodeID, HeadSHA: pr.Head.SHA,
			InstallationID: message.Installation.ID, ChangedAt: pr.UpdatedAt, ChangedBy: message.Sender.Login,
		}}, nil

	case name == "pull_request_review" && message.Action == "submitted" &&
		message.PullRequest != nil && message.Review != nil:
		r := message.Review
		verdict, text := strings.ToLower(r.State), shorten(strings.TrimSpace(r.Body))
		if verdict == "commented" && text == "" {
			return Event{}, nil // only an answer to a comment in the code
		}
		return Event{Review: &store.Review{
			Repo: repo, Number: message.PullRequest.Number, Author: r.User.Login,
			Verdict: verdict, Text: text, URL: r.URL,
		}}, nil

	case name == "workflow_run" && message.WorkflowRun != nil:
		run := message.WorkflowRun
		return Event{Check: &store.Check{
			Repo: repo, HeadSHA: run.HeadSHA, WorkflowID: run.WorkflowID, Name: run.Name,
			RunID: run.ID, Attempt: run.Attempt, State: run.state(), URL: run.URL,
		}}, nil
	}
	return Event{}, nil
}

type user struct {
	Login string `json:"login"`
}

type pullRequest struct {
	Number    int32     `json:"number"`
	NodeID    string    `json:"node_id"`
	Title     string    `json:"title"`
	URL       string    `json:"html_url"`
	User      user      `json:"user"`
	State     string    `json:"state"`
	Draft     bool      `json:"draft"`
	Merged    bool      `json:"merged"`
	UpdatedAt time.Time `json:"updated_at"`
	Head      struct {
		Ref string `json:"ref"`
		SHA string `json:"sha"`
	} `json:"head"`
}

func (p pullRequest) state() string {
	switch {
	case p.Merged:
		return "merged"
	case p.State == "closed":
		return "closed"
	case p.Draft:
		return "draft"
	default:
		return "open"
	}
}

type review struct {
	User  user   `json:"user"`
	State string `json:"state"`
	Body  string `json:"body"`
	URL   string `json:"html_url"`
}

type workflowRun struct {
	ID         int64  `json:"id"`
	WorkflowID int64  `json:"workflow_id"`
	Name       string `json:"name"`
	Attempt    int32  `json:"run_attempt"`
	HeadSHA    string `json:"head_sha"`
	Status     string `json:"status"`
	Conclusion string `json:"conclusion"`
	URL        string `json:"html_url"`
}

func (w workflowRun) state() string {
	if w.Status != "completed" {
		return "running"
	}
	switch w.Conclusion {
	case "success", "neutral":
		return "passed"
	case "skipped":
		return "skipped"
	case "cancelled", "stale":
		return "cancelled"
	default: // failure, timed_out, action_required, startup_failure
		return "failed"
	}
}

func shorten(text string) string {
	letters := []rune(text)
	if len(letters) <= maxReviewLength {
		return text
	}
	return string(letters[:maxReviewLength]) + "..."
}

var taskKey = regexp.MustCompile(`[A-Za-z][A-Za-z0-9]{1,9}-[0-9]{1,9}`)

// TaskNames finds everything that looks like a task key: "chk-142-dark-mode" names
// CHK-142. Whether that task exists is checked later.
func TaskNames(texts ...string) []store.TaskName {
	var names []store.TaskName
	for _, text := range texts {
		for _, at := range taskKey.FindAllStringIndex(text, -1) {
			start, end := at[0], at[1]
			if start > 0 && isWord(text[start-1]) || end < len(text) && isWord(text[end]) {
				continue // part of a longer word
			}
			key, number, _ := strings.Cut(text[start:end], "-")
			n, err := strconv.ParseInt(number, 10, 32)
			if err != nil {
				continue
			}
			names = append(names, store.TaskName{ProjectKey: strings.ToUpper(key), Number: int32(n)})
		}
	}
	return names
}

func isWord(b byte) bool {
	return b >= '0' && b <= '9' || b >= 'a' && b <= 'z' || b >= 'A' && b <= 'Z'
}

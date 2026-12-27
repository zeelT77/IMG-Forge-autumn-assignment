package service

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"

	trackerv1 "forge/tracker/gen/forge/tracker/v1"
)

const secret = "test-secret"

// setupGithub makes project CHK with a repository, and task CHK-1 for Meera.
func setupGithub(t *testing.T) *Tracker {
	t.Helper()
	tracker, _ := setupProject(t)
	tracker.GithubSecret = secret
	repo := "IMG/Chakra"
	_, err := tracker.UpdateProject(as(asha), &trackerv1.UpdateProjectRequest{ProjectKey: "CHK", GithubRepo: &repo})
	if err != nil {
		t.Fatal(err)
	}
	createTask(t, tracker, "Dark mode")
	_, err = tracker.HandoffTask(as(ravi), &trackerv1.HandoffTaskRequest{Task: "CHK-1", AssigneeId: meera})
	if err != nil {
		t.Fatal(err)
	}
	return tracker
}

func event(name, body string) *trackerv1.ReceiveGithubEventRequest {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(body))
	return &trackerv1.ReceiveGithubEventRequest{
		Event: name, DeliveryId: uuid.NewString(), Body: []byte(body),
		Signature: "sha256=" + hex.EncodeToString(mac.Sum(nil)),
	}
}

func receive(t *testing.T, tracker *Tracker, request *trackerv1.ReceiveGithubEventRequest) {
	t.Helper()
	if _, err := tracker.ReceiveGithubEvent(context.Background(), request); err != nil {
		t.Fatal(err)
	}
}

type pull struct {
	number              int
	repo, branch, title string
	state, sha          string
	draft, merged       bool
	second              int // when GitHub changed it
}

func (p pull) event() *trackerv1.ReceiveGithubEventRequest {
	or := func(value, fallback string) string {
		if value == "" {
			return fallback
		}
		return value
	}
	return event("pull_request", fmt.Sprintf(`{
		"action": "edited", "repository": {"full_name": %q}, "installation": {"id": 77}, "sender": {"login": "ravi-gh"},
		"pull_request": {"number": %d, "node_id": "PR_%[2]d", "title": %q, "html_url": "https://github.com/img/chakra/pull/%[2]d",
			"user": {"login": "meera-gh"}, "state": %[4]q, "draft": %t, "merged": %t, "updated_at": "2026-12-27T10:00:%02dZ",
			"head": {"ref": %q, "sha": %q}}}`,
		or(p.repo, "img/chakra"), p.number, or(p.title, "Add dark mode"), or(p.state, "open"), p.draft, p.merged,
		p.second, or(p.branch, "chk-1-dark-mode"), or(p.sha, "aaa")))
}

func run(sha, status, conclusion string, id, attempt int) *trackerv1.ReceiveGithubEventRequest {
	return event("workflow_run", fmt.Sprintf(`{
		"action": "completed", "repository": {"full_name": "img/chakra"},
		"workflow_run": {"id": %d, "workflow_id": 5, "name": "CI", "run_attempt": %d, "head_sha": %q, "status": %q,
			"conclusion": %q, "html_url": "https://github.com/img/chakra/actions/runs/%[1]d"}}`,
		id, attempt, sha, status, conclusion))
}

func taskDetails(t *testing.T, tracker *Tracker, key string) *trackerv1.GetTaskResponse {
	t.Helper()
	response, err := tracker.GetTask(as(ravi), &trackerv1.GetTaskRequest{Task: key})
	if err != nil {
		t.Fatal(err)
	}
	return response
}

// timeline lists the lines that came from GitHub.
func timeline(t *testing.T, tracker *Tracker, key string) []string {
	t.Helper()
	var types []string
	for _, a := range taskDetails(t, tracker, key).GetTimeline() {
		if a.GetActor() == nil {
			types = append(types, a.GetType())
		}
	}
	return types
}

func wantTimeline(t *testing.T, tracker *Tracker, key string, want ...string) {
	t.Helper()
	if got := timeline(t, tracker, key); !slices.Equal(got, want) {
		t.Errorf("timeline of %s: got %v, want %v", key, got, want)
	}
}

func TestOnlyGitHubCanSendEvents(t *testing.T) {
	tracker := setupGithub(t)
	forged := pull{number: 12}.event()
	forged.Signature = "sha256=" + strings.Repeat("0", 64)
	_, err := tracker.ReceiveGithubEvent(context.Background(), forged)
	wantCode(t, err, codes.Unauthenticated)

	changed := pull{number: 12}.event()
	changed.Body = append(changed.Body, ' ')
	_, err = tracker.ReceiveGithubEvent(context.Background(), changed)
	wantCode(t, err, codes.Unauthenticated)
	wantTimeline(t, tracker, "CHK-1")

	tracker.GithubSecret = ""
	_, err = tracker.ReceiveGithubEvent(context.Background(), pull{number: 12}.event())
	wantCode(t, err, codes.FailedPrecondition)
}

func TestPullRequestFindsItsTask(t *testing.T) {
	tracker := setupGithub(t)
	createTask(t, tracker, "Second")
	receive(t, tracker, pull{number: 12}.event())
	receive(t, tracker, pull{number: 13, branch: "patch", title: "CHK-2: fix"}.event())
	// None of these belong to a task.
	receive(t, tracker, pull{number: 14, branch: "patch", title: "Something"}.event())
	receive(t, tracker, pull{number: 15, branch: "chk-99-ghost"}.event())
	receive(t, tracker, pull{number: 16, repo: "stranger/chakra"}.event())

	prs := taskDetails(t, tracker, "CHK-1").GetTask().GetPullRequests()
	if len(prs) != 1 || prs[0].GetNumber() != 12 || prs[0].GetAuthor() != "meera-gh" ||
		prs[0].GetState() != trackerv1.PullRequestState_PULL_REQUEST_STATE_OPEN {
		t.Errorf("CHK-1 has %v", prs)
	}
	if prs := taskDetails(t, tracker, "CHK-2").GetTask().GetPullRequests(); len(prs) != 1 || prs[0].GetNumber() != 13 {
		t.Errorf("CHK-2 has %v", prs)
	}
	line := taskDetails(t, tracker, "CHK-1").GetTimeline()[2]
	if line.GetLinkUrl() != "https://github.com/img/chakra/pull/12" || line.GetData()["by"] != "meera-gh" {
		t.Errorf("got %v", line)
	}
}

func TestLifeOfAPullRequest(t *testing.T) {
	tracker := setupGithub(t)
	receive(t, tracker, pull{number: 12, draft: true, second: 1}.event())
	receive(t, tracker, pull{number: 12, draft: true, second: 2, sha: "bbb"}.event()) // a push
	ready := pull{number: 12, second: 3, sha: "bbb"}.event()
	receive(t, tracker, ready)
	receive(t, tracker, ready) // GitHub sent it twice
	receive(t, tracker, pull{number: 12, state: "closed", second: 5}.event())
	receive(t, tracker, pull{number: 12, second: 4}.event()) // arrived late
	receive(t, tracker, pull{number: 12, second: 6}.event())
	receive(t, tracker, pull{number: 12, state: "closed", merged: true, second: 7}.event())

	wantTimeline(t, tracker, "CHK-1", "pull_request_opened", "pull_request_ready", "pull_request_closed",
		"pull_request_reopened", "pull_request_merged")
	// Merging never finishes the task. A mentor does that.
	if state := taskDetails(t, tracker, "CHK-1").GetTask().GetState(); state == trackerv1.TaskState_TASK_STATE_DONE {
		t.Error("the task is done, but nobody approved it")
	}
}

func TestCheckResults(t *testing.T) {
	tracker := setupGithub(t)
	receive(t, tracker, pull{number: 12, sha: "aaa"}.event())
	checks := func() string {
		var text []string
		for _, c := range taskDetails(t, tracker, "CHK-1").GetTask().GetPullRequests()[0].GetChecks() {
			text = append(text, c.GetName()+" "+checkStateNames[c.GetState()])
		}
		return strings.Join(text, ", ")
	}
	want := func(expected string) {
		t.Helper()
		if got := checks(); got != expected {
			t.Errorf("got checks %q, want %q", got, expected)
		}
	}
	receive(t, tracker, run("aaa", "completed", "failure", 100, 1))
	receive(t, tracker, run("aaa", "in_progress", "", 100, 1)) // arrived late
	want("CI failed")
	receive(t, tracker, run("aaa", "in_progress", "", 100, 2)) // "Re-run jobs"
	want("CI running")
	receive(t, tracker, run("aaa", "completed", "success", 100, 2))
	want("CI passed")
	receive(t, tracker, run("zzz", "completed", "failure", 101, 1)) // some other commit
	want("CI passed")
	receive(t, tracker, pull{number: 12, sha: "bbb", second: 1}.event()) // a push: the old result does not count
	want("")
	wantTimeline(t, tracker, "CHK-1", "pull_request_opened", "ci_failed", "ci_passed")

	response, err := tracker.ListNotifications(as(meera), &trackerv1.ListNotificationsRequest{})
	if err != nil {
		t.Fatal(err)
	}
	if first := response.GetNotifications()[0]; first.GetType() != "ci_failed" || first.GetActor() != nil {
		t.Errorf("got %v, want the failure and nothing about the success", first)
	}
}

func TestAResultBeforeItsPullRequest(t *testing.T) {
	tracker := setupGithub(t)
	receive(t, tracker, run("aaa", "completed", "success", 100, 1))
	receive(t, tracker, pull{number: 12, sha: "aaa"}.event())
	if checks := taskDetails(t, tracker, "CHK-1").GetTask().GetPullRequests()[0].GetChecks(); len(checks) != 1 {
		t.Errorf("got %v", checks)
	}
}

func TestReviewOnGitHub(t *testing.T) {
	tracker := setupGithub(t)
	receive(t, tracker, pull{number: 12}.event())
	receive(t, tracker, event("pull_request_review", `{
		"action": "submitted", "repository": {"full_name": "img/chakra"}, "pull_request": {"number": 12},
		"review": {"user": {"login": "ravi-gh"}, "state": "approved", "body": "Nice", "html_url": "https://github.com/x"}}`))
	found := taskDetails(t, tracker, "CHK-1")
	line := found.GetTimeline()[len(found.GetTimeline())-1]
	if line.GetType() != "github_review" || line.GetData()["verdict"] != "approved" || line.GetData()["note"] != "Nice" {
		t.Errorf("got %v", line)
	}
	if found.GetTask().GetState() == trackerv1.TaskState_TASK_STATE_DONE {
		t.Error("an approval on GitHub finished the task")
	}
}

func TestDraftsBecomeReadyWithTheTask(t *testing.T) {
	tracker := setupGithub(t)
	ctx := context.Background()
	waiting := func() []int32 {
		t.Helper()
		drafts, err := tracker.store.WaitingDrafts(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var numbers []int32
		for _, d := range drafts {
			numbers = append(numbers, d.Number)
		}
		return numbers
	}
	want := func(numbers ...int32) {
		t.Helper()
		if got := waiting(); !slices.Equal(got, numbers) {
			t.Errorf("waiting: got %v, want %v", got, numbers)
		}
	}
	receive(t, tracker, pull{number: 12, draft: true}.event())
	receive(t, tracker, pull{number: 13}.event())
	want()
	if _, err := tracker.SubmitForReview(as(meera), &trackerv1.SubmitForReviewRequest{Task: "CHK-1"}); err != nil {
		t.Fatal(err)
	}
	want(12)
	receive(t, tracker, pull{number: 14, draft: true}.event()) // opened after the task was handed in
	want(12, 14)
	receive(t, tracker, pull{number: 14, second: 1}.event()) // somebody clicked on GitHub
	want(12)
	note := &trackerv1.RequestChangesRequest{Task: "CHK-1", Note: "More tests"}
	if _, err := tracker.RequestChanges(as(ravi), note); err != nil {
		t.Fatal(err)
	}
	want()
}

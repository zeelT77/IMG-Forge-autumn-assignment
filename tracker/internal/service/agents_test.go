package service

import (
	"context"
	"testing"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"

	eventsv1 "forge/tracker/gen/forge/events/v1"
	trackerv1 "forge/tracker/gen/forge/tracker/v1"
	"forge/tracker/internal/auth"
)

func agent() context.Context {
	return auth.WithCaller(context.Background(),
		auth.Caller{MemberID: oldTimer, IsBot: true, Scopes: &[]string{"agent"}})
}

func TestTaskEvents(t *testing.T) {
	tracker, _ := setupProject(t)
	createTask(t, tracker, "Dark mode")
	_, err := tracker.HandoffTask(as(ravi), &trackerv1.HandoffTaskRequest{Task: "CHK-1", AssigneeId: meera, Note: "Start here"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tracker.SubmitForReview(as(meera), &trackerv1.SubmitForReviewRequest{Task: "CHK-1"}); err != nil {
		t.Fatal(err)
	}
	// Refused, so nobody may hear about it.
	_, err = tracker.ApproveTask(as(meera), &trackerv1.ApproveTaskRequest{Task: "CHK-1"})
	wantCode(t, err, codes.PermissionDenied)
	if _, err := tracker.ApproveTask(as(ravi), &trackerv1.ApproveTaskRequest{Task: "CHK-1", Note: "Nice"}); err != nil {
		t.Fatal(err)
	}

	waiting, err := tracker.store.WaitingEvents(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := []struct{ name, actor, assignee, note string }{
		{"task.created", ravi, "", ""},
		{"task.handed_off", ravi, meera, "Start here"},
		{"task.submitted_for_review", meera, meera, ""},
		{"task.approved", ravi, meera, "Nice"},
	}
	if len(waiting) != len(want) {
		t.Fatalf("got %d events, want %d", len(waiting), len(want))
	}
	for i, w := range want {
		var envelope eventsv1.EventEnvelope
		var event eventsv1.TaskEvent
		if err := proto.Unmarshal(waiting[i].Message, &envelope); err != nil {
			t.Fatal(err)
		}
		if err := envelope.GetPayload().UnmarshalTo(&event); err != nil {
			t.Fatal(err)
		}
		if envelope.GetType() != w.name || event.GetTaskKey() != "CHK-1" || event.GetProjectKey() != "CHK" ||
			event.GetActorId() != w.actor || event.GetAssigneeId() != w.assignee || event.GetNote() != w.note {
			t.Errorf("event %d: got %s %v, want %v", i, envelope.GetType(), &event, w)
		}
	}
	if err := tracker.store.EventSent(context.Background(), waiting[0].Position); err != nil {
		t.Fatal(err)
	}
	if left, _ := tracker.store.WaitingEvents(context.Background()); len(left) != 3 {
		t.Errorf("%d events wait, want 3", len(left))
	}
}

func TestAgentsReadAndCommentOnly(t *testing.T) {
	tracker, _ := setupProject(t)
	createTask(t, tracker, "Dark mode")
	projects, err := tracker.ListProjects(agent(), &trackerv1.ListProjectsRequest{})
	if err != nil || len(projects.GetProjects()) != 1 {
		t.Fatalf("projects: %v, %v", projects, err)
	}
	_, err = tracker.AddComment(agent(), &trackerv1.AddCommentRequest{
		Task: "CHK-1", Body: "A suggestion", Visibility: trackerv1.CommentVisibility_COMMENT_VISIBILITY_INTERNAL,
	})
	if err != nil {
		t.Fatal(err)
	}
	for who, want := range map[string]int{ravi: 1, meera: 0} {
		task, err := tracker.GetTask(as(who), &trackerv1.GetTaskRequest{Task: "CHK-1"})
		if err != nil || len(task.GetComments()) != want {
			t.Errorf("%s sees %d comments, want %d (%v)", who, len(task.GetComments()), want, err)
		}
	}
	// The interceptor already stops these. But the rules hold without it, too.
	title := "Changed"
	_, err = tracker.UpdateTask(agent(), &trackerv1.UpdateTaskRequest{Task: "CHK-1", Title: &title})
	wantCode(t, err, codes.PermissionDenied)
	_, err = tracker.CreateTask(agent(), &trackerv1.CreateTaskRequest{ProjectKey: "CHK", Title: "Mine"})
	wantCode(t, err, codes.PermissionDenied)
	_, err = tracker.HandoffTask(agent(), &trackerv1.HandoffTaskRequest{Task: "CHK-1", AssigneeId: meera})
	wantCode(t, err, codes.PermissionDenied)
}

func TestAgentRuns(t *testing.T) {
	tracker, _ := setupProject(t)
	createTask(t, tracker, "Dark mode")
	start := &trackerv1.StartAgentRunRequest{Agent: "triage", TriggerId: "event-1", ProjectKey: "CHK", TaskKey: "CHK-1"}
	_, err := tracker.StartAgentRun(as(asha), start)
	wantCode(t, err, codes.PermissionDenied) // not even an admin may write into this log

	finish := func(state trackerv1.AgentRunState) {
		t.Helper()
		started, err := tracker.StartAgentRun(agent(), start)
		if err != nil || started.GetAlreadyDone() {
			t.Fatalf("started: %v, %v", started, err)
		}
		_, err = tracker.FinishAgentRun(agent(), &trackerv1.FinishAgentRunRequest{
			RunId: started.GetRunId(), State: state, Summary: "It is a bug", Model: "test-1",
			Steps: []*trackerv1.AgentStep{{Name: "get_task", Input: "CHK-1", Milliseconds: 5}},
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	finish(trackerv1.AgentRunState_AGENT_RUN_STATE_FAILED) // may be tried again
	finish(trackerv1.AgentRunState_AGENT_RUN_STATE_DONE)
	again, err := tracker.StartAgentRun(agent(), start)
	if err != nil || !again.GetAlreadyDone() {
		t.Errorf("the same work started twice: %v, %v", again, err)
	}

	_, err = tracker.ListAgentRuns(as(meera), &trackerv1.ListAgentRunsRequest{ProjectKey: "CHK"})
	wantCode(t, err, codes.PermissionDenied) // it can quote internal comments
	list, err := tracker.ListAgentRuns(as(ravi), &trackerv1.ListAgentRunsRequest{ProjectKey: "CHK"})
	if err != nil || len(list.GetRuns()) != 1 {
		t.Fatalf("runs: %v, %v", list, err)
	}
	run := list.GetRuns()[0]
	if run.GetTaskKey() != "CHK-1" || run.GetState() != trackerv1.AgentRunState_AGENT_RUN_STATE_DONE ||
		len(run.GetSteps()) != 1 || run.GetSteps()[0].GetName() != "get_task" || run.GetFinishedAt() == nil {
		t.Errorf("got %v", run)
	}
}

func TestProjectActivity(t *testing.T) {
	tracker, _ := setupProject(t)
	createTask(t, tracker, "Dark mode")
	for since, want := range map[time.Duration]int{-time.Hour: 1, time.Hour: 0} {
		list, err := tracker.ListProjectActivity(agent(), &trackerv1.ListProjectActivityRequest{
			ProjectKey: "CHK", Since: timestamppb.New(time.Now().Add(since)),
		})
		if err != nil || len(list.GetActivities()) != want {
			t.Errorf("since %v: %v, %v, want %d", since, list, err, want)
		}
	}
	_, err := tracker.ListProjectActivity(as(meera), &trackerv1.ListProjectActivityRequest{ProjectKey: "CHK"})
	wantCode(t, err, codes.PermissionDenied)
}

func TestAcceptanceCriteriaOnThePullRequest(t *testing.T) {
	ctx := context.Background()
	tracker := setupGithub(t)
	briefs := func(want int) {
		t.Helper()
		list, err := tracker.store.WaitingBriefs(ctx)
		if err != nil || len(list) != want {
			t.Fatalf("%d waiting, want %d (%v)", len(list), want, err)
		}
		for _, b := range list {
			id := int64(99)
			if err := tracker.store.BriefHandled(ctx, b, &id); err != nil {
				t.Fatal(err)
			}
		}
	}
	briefs(0)
	receive(t, tracker, pull{number: 12, draft: true}.event())
	briefs(1)
	briefs(0) // done
	receive(t, tracker, pull{number: 12, draft: true, sha: "bbb", second: 1}.event())
	briefs(0) // only a new commit

	change := func(request *trackerv1.UpdateTaskRequest) {
		t.Helper()
		request.Task = "CHK-1"
		if _, err := tracker.UpdateTask(as(ravi), request); err != nil {
			t.Fatal(err)
		}
	}
	change(&trackerv1.UpdateTaskRequest{Description: proto.String("More details")})
	briefs(0) // the description stays in Forge
	change(&trackerv1.UpdateTaskRequest{AcceptanceCriteria: proto.String("- A switch")})
	list, err := tracker.store.WaitingBriefs(ctx)
	if err != nil || len(list) != 1 || list[0].Criteria != "- A switch" || list[0].Comment == nil || *list[0].Comment != 99 {
		t.Fatalf("got %+v, %v", list, err)
	}
	// The task changes while GitHub is saving the comment. So it must be done again.
	change(&trackerv1.UpdateTaskRequest{AcceptanceCriteria: proto.String("- Two switches")})
	if err := tracker.store.BriefHandled(ctx, list[0], list[0].Comment); err != nil {
		t.Fatal(err)
	}
	briefs(1)
}

func TestASkippedCheckIsNotShown(t *testing.T) {
	tracker := setupGithub(t)
	receive(t, tracker, pull{number: 12}.event())
	receive(t, tracker, run("aaa", "in_progress", "", 100, 1))
	receive(t, tracker, run("aaa", "completed", "skipped", 100, 1))
	if checks := taskDetails(t, tracker, "CHK-1").GetTask().GetPullRequests()[0].GetChecks(); len(checks) != 0 {
		t.Errorf("got %v", checks)
	}
	wantTimeline(t, tracker, "CHK-1", "pull_request_opened")
}

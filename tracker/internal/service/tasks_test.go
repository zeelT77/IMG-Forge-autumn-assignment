package service

import (
	"context"
	"fmt"
	"slices"
	"sync"
	"testing"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	trackerv1 "forge/tracker/gen/forge/tracker/v1"
)

const (
	backlog    = trackerv1.TaskState_TASK_STATE_BACKLOG
	todo       = trackerv1.TaskState_TASK_STATE_TODO
	inProgress = trackerv1.TaskState_TASK_STATE_IN_PROGRESS
	inReview   = trackerv1.TaskState_TASK_STATE_IN_REVIEW
	done       = trackerv1.TaskState_TASK_STATE_DONE
	cancelled  = trackerv1.TaskState_TASK_STATE_CANCELLED
)

func move(tracker *Tracker, caller, task string, state trackerv1.TaskState) (*trackerv1.Task, error) {
	response, err := tracker.UpdateTask(as(caller), &trackerv1.UpdateTaskRequest{Task: task, State: &state})
	return response.GetTask(), err
}

func handoff(tracker *Tracker, ctx context.Context, task, assignee string) (*trackerv1.Task, error) {
	response, err := tracker.HandoffTask(ctx, &trackerv1.HandoffTaskRequest{
		Task: task, AssigneeId: assignee, Note: "Start with the tests",
	})
	return response.GetTask(), err
}

func mustMove(t *testing.T, tracker *Tracker, caller, task string, states ...trackerv1.TaskState) {
	t.Helper()
	for _, state := range states {
		if _, err := move(tracker, caller, task, state); err != nil {
			t.Fatalf("move to %v: %v", state, err)
		}
	}
}

func mustHandoff(t *testing.T, tracker *Tracker, task, assignee string) {
	t.Helper()
	if _, err := handoff(tracker, as(ravi), task, assignee); err != nil {
		t.Fatal(err)
	}
}

// The whole path from the assignment: raise, hand off, work, review, approve.
func TestTaskFromStartToDone(t *testing.T) {
	tracker, _ := setupProject(t)
	task := createTask(t, tracker, "Dark mode").GetKey()

	assigned, err := handoff(tracker, as(ravi), task, meera)
	if err != nil || assigned.GetAssignee().GetName() != "Meera" {
		t.Fatalf("handoff: %v, %v", assigned, err)
	}
	mustMove(t, tracker, meera, task, inProgress, inReview)
	_, err = tracker.ApproveTask(as(meera), &trackerv1.ApproveTaskRequest{Task: task})
	wantCode(t, err, codes.PermissionDenied)
	approved, err := tracker.ApproveTask(as(ravi), &trackerv1.ApproveTaskRequest{Task: task})
	if err != nil || approved.GetTask().GetState() != done || approved.GetTask().GetVersion() != 5 {
		t.Fatalf("approve: %v, %v", approved, err)
	}

	response, err := tracker.GetTask(as(meera), &trackerv1.GetTaskRequest{Task: task})
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, a := range response.GetTimeline() {
		got = append(got, fmt.Sprintf("%s %s %s>%s %s>%s %s", a.GetActor().GetName(), a.GetType(),
			a.GetData()["from"], a.GetData()["to"],
			a.GetFromPerson().GetName(), a.GetToPerson().GetName(), a.GetData()["note"]))
	}
	want := []string{
		"Ravi created > > ",
		"Ravi handoff > >Meera Start with the tests",
		"Meera state_changed backlog>in_progress > ",
		"Meera state_changed in_progress>in_review > ",
		"Ravi approved in_review>done > ",
	}
	if !slices.Equal(got, want) {
		t.Errorf("timeline:\n got %q\nwant %q", got, want)
	}
}

func TestWhoMayMoveATask(t *testing.T) {
	tracker, _ := setupProject(t)
	task := createTask(t, tracker, "Dark mode").GetKey()

	_, err := move(tracker, meera, task, inProgress) // not assigned to her yet
	wantCode(t, err, codes.PermissionDenied)
	_, err = move(tracker, ravi, task, inReview) // nobody has worked on it
	wantCode(t, err, codes.FailedPrecondition)
	_, err = move(tracker, nobody, task, todo)
	wantCode(t, err, codes.NotFound)

	mustHandoff(t, tracker, task, meera)
	mustMove(t, tracker, meera, task, todo, inProgress)
	for state, want := range map[trackerv1.TaskState]codes.Code{
		backlog: codes.PermissionDenied, cancelled: codes.PermissionDenied,
		done: codes.FailedPrecondition, trackerv1.TaskState_TASK_STATE_UNSPECIFIED: codes.InvalidArgument,
	} {
		_, err = move(tracker, meera, task, state)
		wantCode(t, err, want)
	}
	_, err = move(tracker, ravi, task, done) // mentors must use ApproveTask too
	wantCode(t, err, codes.FailedPrecondition)

	mustMove(t, tracker, ravi, task, cancelled)
	_, err = move(tracker, meera, task, todo) // only a mentor can reopen it
	wantCode(t, err, codes.PermissionDenied)
	mustMove(t, tracker, ravi, task, todo)
}

func TestDevelopersCannotEditFields(t *testing.T) {
	tracker, _ := setupProject(t)
	task := createTask(t, tracker, "Dark mode").GetKey()
	mustHandoff(t, tracker, task, meera)
	urgent, title, state := trackerv1.TaskPriority_TASK_PRIORITY_URGENT, "Easier", inProgress
	for _, request := range []*trackerv1.UpdateTaskRequest{
		{Task: task, Priority: &urgent}, {Task: task, Title: &title},
		{Task: task, State: &state, Title: &title},
	} {
		_, err := tracker.UpdateTask(as(meera), request)
		wantCode(t, err, codes.PermissionDenied)
	}
}

func TestUpdateFields(t *testing.T) {
	tracker, _ := setupProject(t)
	created, err := tracker.CreateTask(as(ravi), &trackerv1.CreateTaskRequest{
		ProjectKey: "CHK", Title: "Old", Description: "Keep me", AcceptanceCriteria: "Remove me",
	})
	if err != nil {
		t.Fatal(err)
	}
	key := created.GetTask().GetKey()
	title, empty, urgent := " New ", "", trackerv1.TaskPriority_TASK_PRIORITY_URGENT
	request := &trackerv1.UpdateTaskRequest{Task: key, Title: &title, AcceptanceCriteria: &empty, Priority: &urgent}
	response, err := tracker.UpdateTask(as(ravi), request)
	if err != nil {
		t.Fatal(err)
	}
	task := response.GetTask()
	if task.GetTitle() != "New" || task.GetDescription() != "Keep me" || task.GetAcceptanceCriteria() != "" ||
		task.GetPriority() != urgent || task.GetVersion() != 2 {
		t.Errorf("got %v", task)
	}

	// Sending the same values again is not a change.
	response, err = tracker.UpdateTask(as(ravi), request)
	if err != nil || response.GetTask().GetVersion() != 2 {
		t.Errorf("repeated: %v, %v", response, err)
	}
	details, err := tracker.GetTask(as(ravi), &trackerv1.GetTaskRequest{Task: key})
	if err != nil {
		t.Fatal(err)
	}
	last := details.GetTimeline()[len(details.GetTimeline())-1]
	if last.GetType() != "edited" || last.GetData()["fields"] != "title, acceptance criteria" {
		t.Errorf("last timeline entry: %v", last)
	}

	_, err = tracker.UpdateTask(as(ravi), &trackerv1.UpdateTaskRequest{Task: key, Title: &empty})
	wantCode(t, err, codes.InvalidArgument)
}

func TestOnlyOneOfTwoEditsAtTheSameVersionWins(t *testing.T) {
	tracker, _ := setupProject(t)
	task := createTask(t, tracker, "Dark mode")
	version := task.GetVersion()
	var wait sync.WaitGroup
	results := make([]codes.Code, 10)
	for i := range results {
		wait.Go(func() {
			title := fmt.Sprint("Title ", i)
			_, err := tracker.UpdateTask(as(ravi), &trackerv1.UpdateTaskRequest{
				Task: task.GetKey(), ExpectedVersion: &version, Title: &title,
			})
			results[i] = status.Code(err)
		})
	}
	wait.Wait()
	won := 0
	for _, code := range results {
		if code == codes.OK {
			won++
		} else if code != codes.Aborted {
			t.Errorf("got %v, want Aborted", code)
		}
	}
	if won != 1 {
		t.Errorf("%d edits won, want 1", won)
	}
}

func TestHandoffRules(t *testing.T) {
	tracker, _ := setupProject(t)
	task := createTask(t, tracker, "Dark mode").GetKey()
	for _, test := range []struct {
		ctx      context.Context
		assignee string
		want     codes.Code
	}{
		{as(meera), meera, codes.PermissionDenied},
		{bot(), meera, codes.PermissionDenied},         // the AI never assigns
		{as(ravi), ravi, codes.FailedPrecondition},     // a mentor, not a developer
		{as(ravi), oldTimer, codes.FailedPrecondition}, // graduated
		{as(ravi), nobody, codes.NotFound},
		{as(nobody), meera, codes.NotFound},
		{as(ravi), meera, codes.OK},
		{as(ravi), meera, codes.FailedPrecondition}, // she already has it
	} {
		_, err := handoff(tracker, test.ctx, task, test.assignee)
		wantCode(t, err, test.want)
	}

	mustMove(t, tracker, ravi, task, cancelled)
	_, err := handoff(tracker, as(ravi), task, meera)
	wantCode(t, err, codes.FailedPrecondition)
}

func TestApprovalRules(t *testing.T) {
	tracker, _ := setupProject(t)
	task := createTask(t, tracker, "Dark mode").GetKey()
	approve := func(ctx context.Context) error {
		_, err := tracker.ApproveTask(ctx, &trackerv1.ApproveTaskRequest{Task: task})
		return err
	}
	wantCode(t, approve(as(ravi)), codes.FailedPrecondition) // not in review
	mustHandoff(t, tracker, task, meera)
	mustMove(t, tracker, meera, task, inReview)
	wantCode(t, approve(bot()), codes.PermissionDenied) // approval is always a person
	wantCode(t, approve(as(asha)), codes.OK)
}

func TestSubmitForReview(t *testing.T) {
	tracker, _ := setupProject(t)
	task := createTask(t, tracker, "Dark mode").GetKey()
	submit := func(caller string, version *uint32) (*trackerv1.Task, error) {
		response, err := tracker.SubmitForReview(as(caller),
			&trackerv1.SubmitForReviewRequest{Task: task, ExpectedVersion: version})
		return response.GetTask(), err
	}
	_, err := submit(ravi, nil) // nobody has worked on it
	wantCode(t, err, codes.FailedPrecondition)
	_, err = submit(meera, nil) // not assigned to her yet
	wantCode(t, err, codes.PermissionDenied)

	mustHandoff(t, tracker, task, meera)
	mustMove(t, tracker, meera, task, inProgress)
	old := uint32(1)
	_, err = submit(meera, &old)
	wantCode(t, err, codes.Aborted)
	submitted, err := submit(meera, nil)
	if err != nil || submitted.GetState() != inReview {
		t.Fatalf("got %v, %v", submitted, err)
	}
	_, err = submit(meera, nil) // twice
	wantCode(t, err, codes.FailedPrecondition)

	details, err := tracker.GetTask(as(meera), &trackerv1.GetTaskRequest{Task: task})
	if err != nil {
		t.Fatal(err)
	}
	last := details.GetTimeline()[len(details.GetTimeline())-1]
	if last.GetType() != "state_changed" || last.GetData()["to"] != "in_review" || last.GetActor().GetName() != "Meera" {
		t.Errorf("last timeline entry: %v", last)
	}

	mustMove(t, tracker, ravi, task, cancelled)
	_, err = submit(ravi, nil)
	wantCode(t, err, codes.FailedPrecondition)
}

func TestSearchTasks(t *testing.T) {
	tracker, _ := setupProject(t)
	if _, err := tracker.CreateProject(as(asha), &trackerv1.CreateProjectRequest{
		Key: "NB", Name: "Noticeboard", LeadId: ravi,
	}); err != nil {
		t.Fatal(err)
	}
	for _, request := range []*trackerv1.CreateTaskRequest{
		{ProjectKey: "CHK", Title: "Dark mode"},
		{ProjectKey: "CHK", Title: "Fix login", Description: "Broken in DARK theme"},
		{ProjectKey: "CHK", Title: "100% width"},
		{ProjectKey: "NB", Title: "Dark sidebar"},
	} {
		if _, err := tracker.CreateTask(as(ravi), request); err != nil {
			t.Fatal(err)
		}
	}
	for _, test := range []struct {
		caller, query, project string
		want                   []string
	}{
		{ravi, "dark", "", []string{"NB-1", "CHK-2", "CHK-1"}},
		{asha, "dark", "", []string{"NB-1", "CHK-2", "CHK-1"}},
		{meera, "dark", "", []string{"CHK-2", "CHK-1"}}, // not in NB
		{ravi, "dark", "nb", []string{"NB-1"}},
		{ravi, "chk-3", "", []string{"CHK-3"}},
		{ravi, "%", "", []string{"CHK-3"}}, // plain text, not a wildcard
		{nobody, "dark", "", nil},
	} {
		response, err := tracker.SearchTasks(as(test.caller),
			&trackerv1.SearchTasksRequest{Query: test.query, ProjectKey: test.project})
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, task := range response.GetTasks() {
			got = append(got, task.GetKey())
		}
		if !slices.Equal(got, test.want) {
			t.Errorf("%q in %q: got %v, want %v", test.query, test.project, got, test.want)
		}
	}
	_, err := tracker.SearchTasks(as(meera), &trackerv1.SearchTasksRequest{Query: "dark", ProjectKey: "NB"})
	wantCode(t, err, codes.NotFound)
	_, err = tracker.SearchTasks(as(meera), &trackerv1.SearchTasksRequest{Query: " "})
	wantCode(t, err, codes.InvalidArgument)
}

func TestInternalCommentsAreForMentors(t *testing.T) {
	tracker, _ := setupProject(t)
	task := createTask(t, tracker, "Dark mode").GetKey()
	internal := trackerv1.CommentVisibility_COMMENT_VISIBILITY_INTERNAL
	add := func(caller, body string, visibility trackerv1.CommentVisibility, mentions ...string) (*trackerv1.Comment, error) {
		response, err := tracker.AddComment(as(caller), &trackerv1.AddCommentRequest{
			Task: task, Body: body, Visibility: visibility, MentionedMemberIds: mentions,
		})
		return response.GetComment(), err
	}

	comment, err := add(ravi, "Hi @Meera", 0, meera, meera)
	if err != nil || comment.GetAuthor().GetName() != "Ravi" || len(comment.GetMentions()) != 1 ||
		comment.GetMentions()[0].GetName() != "Meera" ||
		comment.GetVisibility() != trackerv1.CommentVisibility_COMMENT_VISIBILITY_PUBLIC {
		t.Fatalf("got %v, %v", comment, err)
	}
	_, err = add(meera, "Thanks", 0)
	wantCode(t, err, codes.OK)
	_, err = add(ravi, "She is new, help her", internal)
	wantCode(t, err, codes.OK)

	_, err = add(meera, "Secret", internal)
	wantCode(t, err, codes.PermissionDenied)
	_, err = add(ravi, "About @Meera", internal, meera) // she could not read it
	wantCode(t, err, codes.InvalidArgument)
	_, err = add(ravi, "Hi", 0, nobody)
	wantCode(t, err, codes.InvalidArgument)
	_, err = add(ravi, "  ", 0)
	wantCode(t, err, codes.InvalidArgument)
	_, err = add(nobody, "Hi", 0)
	wantCode(t, err, codes.NotFound)

	for caller, want := range map[string]int{ravi: 3, asha: 3, meera: 2} {
		response, err := tracker.GetTask(as(caller), &trackerv1.GetTaskRequest{Task: task})
		if err != nil || len(response.GetComments()) != want {
			t.Errorf("%s sees %d comments, want %d (%v)", caller, len(response.GetComments()), want, err)
		}
	}
}

func TestMyTasksAndFilters(t *testing.T) {
	tracker, _ := setupProject(t)
	low, urgent := trackerv1.TaskPriority_TASK_PRIORITY_LOW, trackerv1.TaskPriority_TASK_PRIORITY_URGENT
	for _, priority := range []trackerv1.TaskPriority{low, urgent, low, urgent} {
		_, err := tracker.CreateTask(as(ravi), &trackerv1.CreateTaskRequest{ProjectKey: "CHK", Title: "Task", Priority: priority})
		if err != nil {
			t.Fatal(err)
		}
	}
	for _, key := range []string{"CHK-1", "CHK-2", "CHK-3"} {
		mustHandoff(t, tracker, key, meera)
	}
	mustMove(t, tracker, ravi, "CHK-3", cancelled)

	keys := func(tasks []*trackerv1.Task) (result []string) {
		for _, task := range tasks {
			result = append(result, task.GetKey())
		}
		return result
	}
	mine, err := tracker.ListMyTasks(as(meera), &trackerv1.ListMyTasksRequest{})
	if got := keys(mine.GetTasks()); err != nil || !slices.Equal(got, []string{"CHK-2", "CHK-1"}) {
		t.Errorf("my tasks: %v, %v", got, err)
	}
	list, err := tracker.ListTasks(as(ravi), &trackerv1.ListTasksRequest{ProjectKey: "CHK", Priority: urgent, AssigneeId: meera})
	if got := keys(list.GetTasks()); err != nil || !slices.Equal(got, []string{"CHK-2"}) {
		t.Errorf("filtered: %v, %v", got, err)
	}
}

func TestListProjectMembers(t *testing.T) {
	tracker, _ := setupProject(t)
	_, err := tracker.AddProjectMember(as(asha), &trackerv1.AddProjectMemberRequest{
		ProjectKey: "CHK", MemberId: ravi, Role: trackerv1.ProjectRole_PROJECT_ROLE_DEVELOPER,
	})
	if err != nil {
		t.Fatal(err)
	}
	response, err := tracker.ListProjectMembers(as(meera), &trackerv1.ListProjectMembersRequest{ProjectKey: "CHK"})
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, member := range response.GetMembers() {
		got = append(got, fmt.Sprint(member.GetPerson().GetName(), member.GetRoles()))
	}
	want := []string{"Meera[PROJECT_ROLE_DEVELOPER]", "Ravi[PROJECT_ROLE_DEVELOPER PROJECT_ROLE_MENTOR]"}
	if !slices.Equal(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
	_, err = tracker.ListProjectMembers(as(nobody), &trackerv1.ListProjectMembersRequest{ProjectKey: "CHK"})
	wantCode(t, err, codes.NotFound)
}

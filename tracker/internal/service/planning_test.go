package service

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"

	"google.golang.org/grpc/codes"

	trackerv1 "forge/tracker/gen/forge/tracker/v1"
)

func getTask(t *testing.T, tracker *Tracker, caller, key string) *trackerv1.GetTaskResponse {
	t.Helper()
	response, err := tracker.GetTask(as(caller), &trackerv1.GetTaskRequest{Task: key})
	if err != nil {
		t.Fatal(err)
	}
	return response
}

func lastActivity(t *testing.T, tracker *Tracker, key string) *trackerv1.Activity {
	t.Helper()
	timeline := getTask(t, tracker, ravi, key).GetTimeline()
	return timeline[len(timeline)-1]
}

func TestPlanningATask(t *testing.T) {
	tracker, _ := setupProject(t)
	label := func(name, color string) (*trackerv1.Label, error) {
		response, err := tracker.CreateLabel(as(ravi), &trackerv1.CreateLabelRequest{ProjectKey: "CHK", Name: name, Color: color})
		return response.GetLabel(), err
	}
	ui, err := label(" UI ", "blue")
	if err != nil || ui.GetName() != "UI" {
		t.Fatalf("got %v, %v", ui, err)
	}
	backend, err := label("backend", "teal")
	wantCode(t, err, codes.OK)
	_, err = label("ui", "red")
	wantCode(t, err, codes.AlreadyExists)
	_, err = label("Fast", "pink")
	wantCode(t, err, codes.InvalidArgument)
	_, err = tracker.CreateLabel(as(meera), &trackerv1.CreateLabelRequest{ProjectKey: "CHK", Name: "Mine", Color: "red"})
	wantCode(t, err, codes.PermissionDenied)

	created, err := tracker.CreateMilestone(as(ravi), &trackerv1.CreateMilestoneRequest{ProjectKey: "CHK", Name: "Demo", DueDate: "2027-01-05"})
	if err != nil {
		t.Fatal(err)
	}
	demo := created.GetMilestone().GetMilestoneId()

	made, err := tracker.CreateTask(as(ravi), &trackerv1.CreateTaskRequest{
		ProjectKey: "CHK", Title: "Dark mode", DueDate: "2026-12-30", Estimate: 3, MilestoneId: demo,
		LabelIds: []string{ui.GetLabelId(), ui.GetLabelId()},
	})
	if err != nil {
		t.Fatal(err)
	}
	task := made.GetTask()
	if task.GetDueDate() != "2026-12-30" || task.GetEstimate() != 3 || task.GetMilestone().GetName() != "Demo" ||
		len(task.GetLabels()) != 1 || task.GetLabels()[0].GetColor() != "blue" {
		t.Errorf("got %v", task)
	}

	key, empty, later := task.GetKey(), "", "2027-01-02"
	five := uint32(5)
	reviewer := ravi
	updated, err := tracker.UpdateTask(as(ravi), &trackerv1.UpdateTaskRequest{
		Task: key, DueDate: &later, Estimate: &five, MilestoneId: &empty, ReviewerId: &reviewer,
		Labels: &trackerv1.LabelIds{LabelIds: []string{backend.GetLabelId(), ui.GetLabelId()}},
	})
	if err != nil {
		t.Fatal(err)
	}
	task = updated.GetTask()
	if task.GetDueDate() != later || task.GetEstimate() != 5 || task.Milestone != nil || len(task.GetLabels()) != 2 ||
		task.GetReviewer().GetName() != "Ravi" || task.GetVersion() != 2 {
		t.Errorf("got %v", task)
	}
	var kinds []string
	for _, activity := range getTask(t, tracker, ravi, key).GetTimeline() {
		kinds = append(kinds, activity.GetType())
	}
	want := []string{"created", "due_date_changed", "estimate_changed", "milestone_changed", "reviewer_changed", "labels_changed"}
	if !slices.Equal(kinds, want) {
		t.Errorf("timeline: %v", kinds)
	}

	// Fields that are not sent stay, and an empty list removes the labels.
	updated, err = tracker.UpdateTask(as(ravi), &trackerv1.UpdateTaskRequest{Task: key, Labels: &trackerv1.LabelIds{}})
	if err != nil || len(updated.GetTask().GetLabels()) != 0 || updated.GetTask().GetEstimate() != 5 {
		t.Errorf("got %v, %v", updated, err)
	}

	four, bad, stranger := uint32(4), "30-12-2026", meera
	for name, request := range map[string]*trackerv1.UpdateTaskRequest{
		"a date in another format":     {Task: key, DueDate: &bad},
		"an estimate we do not have":   {Task: key, Estimate: &four},
		"a milestone that is not here": {Task: key, MilestoneId: &stranger},
		"a label that is not here":     {Task: key, Labels: &trackerv1.LabelIds{LabelIds: []string{nobody}}},
	} {
		if _, err := tracker.UpdateTask(as(ravi), request); err == nil {
			t.Errorf("%s was accepted", name)
		} else {
			wantCode(t, err, codes.InvalidArgument)
		}
	}
	_, err = tracker.UpdateTask(as(ravi), &trackerv1.UpdateTaskRequest{Task: key, ReviewerId: &stranger}) // a developer
	wantCode(t, err, codes.FailedPrecondition)
	mustHandoff(t, tracker, key, meera)
	_, err = tracker.UpdateTask(as(meera), &trackerv1.UpdateTaskRequest{Task: key, Estimate: &five}) // no cheating
	wantCode(t, err, codes.PermissionDenied)
}

func TestLabelsAndMilestonesOfTheProject(t *testing.T) {
	tracker, _ := setupProject(t)
	ctx := as(ravi)
	milestone, err := tracker.CreateMilestone(ctx, &trackerv1.CreateMilestoneRequest{ProjectKey: "CHK", Name: "Demo"})
	if err != nil {
		t.Fatal(err)
	}
	id := milestone.GetMilestone().GetMilestoneId()
	label, err := tracker.CreateLabel(ctx, &trackerv1.CreateLabelRequest{ProjectKey: "CHK", Name: "UI", Color: "blue"})
	if err != nil {
		t.Fatal(err)
	}
	for range 3 {
		_, err := tracker.CreateTask(ctx, &trackerv1.CreateTaskRequest{
			ProjectKey: "CHK", Title: "Task", MilestoneId: id, LabelIds: []string{label.GetLabel().GetLabelId()},
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	finish(t, tracker, "CHK-1", "")
	mustMove(t, tracker, ravi, "CHK-2", cancelled) // not counted

	renamed, err := tracker.UpdateMilestone(ctx, &trackerv1.UpdateMilestoneRequest{
		ProjectKey: "CHK", MilestoneId: id, Name: "Final demo", DueDate: "2027-01-05",
	})
	if m := renamed.GetMilestone(); err != nil || m.GetName() != "Final demo" || m.GetTasksDone() != 1 || m.GetTasksTotal() != 2 {
		t.Errorf("got %v, %v", m, err)
	}
	project, err := tracker.GetProject(as(meera), &trackerv1.GetProjectRequest{ProjectKey: "CHK"})
	if err != nil || len(project.GetLabels()) != 1 || len(project.GetMilestones()) != 1 {
		t.Errorf("got %v, %v", project, err)
	}

	_, err = tracker.DeleteLabel(ctx, &trackerv1.DeleteLabelRequest{ProjectKey: "CHK", LabelId: label.GetLabel().GetLabelId()})
	wantCode(t, err, codes.OK)
	_, err = tracker.DeleteMilestone(ctx, &trackerv1.DeleteMilestoneRequest{ProjectKey: "CHK", MilestoneId: id})
	wantCode(t, err, codes.OK)
	_, err = tracker.DeleteMilestone(ctx, &trackerv1.DeleteMilestoneRequest{ProjectKey: "CHK", MilestoneId: id})
	wantCode(t, err, codes.NotFound)
	if task := getTask(t, tracker, ravi, "CHK-3").GetTask(); len(task.GetLabels()) != 0 || task.Milestone != nil {
		t.Errorf("got %v", task)
	}
}

func TestChecklist(t *testing.T) {
	tracker, _ := setupProject(t)
	key := createTask(t, tracker, "Dark mode").GetKey()
	add := func(caller, text string) (*trackerv1.ChecklistItem, error) {
		response, err := tracker.AddChecklistItem(as(caller), &trackerv1.AddChecklistItemRequest{Task: key, Text: text})
		return response.GetItem(), err
	}
	_, err := add(meera, "Write the switch") // not hers yet
	wantCode(t, err, codes.PermissionDenied)
	mustHandoff(t, tracker, key, meera)
	first, err := add(meera, " Write the switch ")
	wantCode(t, err, codes.OK)
	_, err = add(ravi, "Remember the choice")
	wantCode(t, err, codes.OK)
	_, err = add(meera, strings.Repeat("अ", 201))
	wantCode(t, err, codes.InvalidArgument)

	yes := true
	updated, err := tracker.UpdateChecklistItem(as(meera), &trackerv1.UpdateChecklistItemRequest{Task: key, ItemId: first.GetItemId(), Done: &yes})
	if err != nil || !updated.GetItem().GetDone() || updated.GetItem().GetText() != "Write the switch" {
		t.Errorf("got %v, %v", updated, err)
	}
	details := getTask(t, tracker, meera, key)
	if task := details.GetTask(); task.GetChecklistDone() != 1 || task.GetChecklistTotal() != 2 || task.GetVersion() != 2 {
		t.Errorf("got %v", task) // version 2 is from the handoff
	}
	if items := details.GetChecklist(); len(items) != 2 || items[0].GetItemId() != first.GetItemId() {
		t.Errorf("got %v", items)
	}

	// An item can only be reached through its own task.
	other := createTask(t, tracker, "Other").GetKey()
	_, err = tracker.RemoveChecklistItem(as(ravi), &trackerv1.RemoveChecklistItemRequest{Task: other, ItemId: first.GetItemId()})
	wantCode(t, err, codes.NotFound)
	_, err = tracker.RemoveChecklistItem(as(ravi), &trackerv1.RemoveChecklistItemRequest{Task: key, ItemId: first.GetItemId()})
	wantCode(t, err, codes.OK)
}

func TestDependencies(t *testing.T) {
	tracker, _ := setupProject(t)
	for range 3 {
		createTask(t, tracker, "Task")
	}
	wait := func(caller, task, blocker string) error {
		_, err := tracker.AddBlocker(as(caller), &trackerv1.AddBlockerRequest{Task: task, BlockedBy: blocker})
		return err
	}
	wantCode(t, wait(meera, "CHK-2", "CHK-1"), codes.PermissionDenied)
	wantCode(t, wait(ravi, "CHK-2", "CHK-1"), codes.OK)
	wantCode(t, wait(ravi, "CHK-2", "CHK-1"), codes.OK) // twice is fine
	wantCode(t, wait(ravi, "CHK-3", "CHK-2"), codes.OK)
	wantCode(t, wait(ravi, "CHK-1", "CHK-3"), codes.FailedPrecondition) // 1 -> 2 -> 3 -> 1
	wantCode(t, wait(ravi, "CHK-1", "CHK-1"), codes.FailedPrecondition)
	if _, err := tracker.CreateProject(as(asha), &trackerv1.CreateProjectRequest{Key: "NB", Name: "Noticeboard", LeadId: ravi}); err != nil {
		t.Fatal(err)
	}
	if _, err := tracker.CreateTask(as(ravi), &trackerv1.CreateTaskRequest{ProjectKey: "NB", Title: "Other"}); err != nil {
		t.Fatal(err)
	}
	wantCode(t, wait(ravi, "CHK-1", "NB-1"), codes.InvalidArgument)

	details := getTask(t, tracker, meera, "CHK-2")
	if len(details.GetBlockedBy()) != 1 || details.GetBlockedBy()[0].GetKey() != "CHK-1" ||
		len(details.GetBlocks()) != 1 || details.GetBlocks()[0].GetKey() != "CHK-3" ||
		details.GetTask().GetOpenBlockers() != 1 {
		t.Errorf("got %v", details)
	}
	if last := lastActivity(t, tracker, "CHK-2"); last.GetType() != "blocker_added" || last.GetData()["task"] != "CHK-1" {
		t.Errorf("got %v", last)
	}

	mustHandoff(t, tracker, "CHK-2", meera)
	finish(t, tracker, "CHK-1", "")
	if open := getTask(t, tracker, meera, "CHK-2").GetTask().GetOpenBlockers(); open != 0 {
		t.Errorf("%d blockers are still open", open)
	}
	if got := notificationsOf(t, tracker, meera)[0]; got != "unblocked CHK-2" && got != "approved CHK-1" {
		t.Errorf("got %q", got)
	}

	_, err := tracker.RemoveBlocker(as(ravi), &trackerv1.RemoveBlockerRequest{Task: "CHK-2", BlockedBy: "CHK-1"})
	wantCode(t, err, codes.OK)
	_, err = tracker.RemoveBlocker(as(ravi), &trackerv1.RemoveBlockerRequest{Task: "CHK-2", BlockedBy: "CHK-1"})
	wantCode(t, err, codes.NotFound)
}

func TestAdminsManageProjects(t *testing.T) {
	tracker, _ := setupProject(t)
	name, repo, badRepo, archived := "Chakra 2", "img/chakra", "https://github.com/img/chakra", trackerv1.ProjectStatus_PROJECT_STATUS_ARCHIVED
	update := func(ctx context.Context, request *trackerv1.UpdateProjectRequest) error {
		request.ProjectKey = "CHK"
		_, err := tracker.UpdateProject(ctx, request)
		return err
	}
	wantCode(t, update(as(ravi), &trackerv1.UpdateProjectRequest{Name: &name}), codes.PermissionDenied)
	wantCode(t, update(as(asha), &trackerv1.UpdateProjectRequest{GithubRepo: &badRepo}), codes.InvalidArgument)
	wantCode(t, update(as(asha), &trackerv1.UpdateProjectRequest{Name: &name, GithubRepo: &repo}), codes.OK)

	role := func(member string, role trackerv1.ProjectRole) error {
		_, err := tracker.RemoveProjectMember(as(asha), &trackerv1.RemoveProjectMemberRequest{ProjectKey: "CHK", MemberId: member, Role: role})
		return err
	}
	mentor, developer := trackerv1.ProjectRole_PROJECT_ROLE_MENTOR, trackerv1.ProjectRole_PROJECT_ROLE_DEVELOPER
	wantCode(t, role(ravi, mentor), codes.FailedPrecondition) // the lead
	wantCode(t, role(meera, mentor), codes.NotFound)
	task := createTask(t, tracker, "Dark mode").GetKey()
	mustHandoff(t, tracker, task, meera)
	wantCode(t, role(meera, developer), codes.OK)
	if !getTask(t, tracker, ravi, task).GetTask().GetAssignee().GetHasLeft() {
		t.Error("the task should show that Meera is not in the project any more")
	}

	wantCode(t, update(as(asha), &trackerv1.UpdateProjectRequest{Status: &archived}), codes.OK)
	_, err := tracker.CreateTask(as(ravi), &trackerv1.CreateTaskRequest{ProjectKey: "CHK", Title: "Too late"})
	wantCode(t, err, codes.FailedPrecondition)
}

// finish takes a task all the way, with Meera as the developer.
func finish(t *testing.T, tracker *Tracker, key, note string) {
	t.Helper()
	if task := getTask(t, tracker, ravi, key).GetTask(); task.GetAssignee() == nil {
		mustHandoff(t, tracker, key, meera)
	}
	mustMove(t, tracker, meera, key, inProgress, inReview)
	if _, err := tracker.ApproveTask(as(ravi), &trackerv1.ApproveTaskRequest{Task: key, Note: note}); err != nil {
		t.Fatal(err)
	}
}

func notificationsOf(t *testing.T, tracker *Tracker, member string) []string {
	t.Helper()
	response, err := tracker.ListNotifications(as(member), &trackerv1.ListNotificationsRequest{})
	if err != nil {
		t.Fatal(err)
	}
	result := []string{}
	for _, n := range response.GetNotifications() {
		result = append(result, fmt.Sprintf("%s %s", n.GetType(), n.GetTaskKey()))
	}
	return result
}

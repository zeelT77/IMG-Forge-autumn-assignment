package service

import (
	"slices"
	"testing"

	"google.golang.org/grpc/codes"

	trackerv1 "forge/tracker/gen/forge/tracker/v1"
)

func TestReviewWithChangesAndNotifications(t *testing.T) {
	tracker, _ := setupProject(t)
	key := createTask(t, tracker, "Dark mode").GetKey()
	mustHandoff(t, tracker, key, meera)
	sendBack := func(caller, note string) error {
		_, err := tracker.RequestChanges(as(caller), &trackerv1.RequestChangesRequest{Task: key, Note: note})
		return err
	}
	wantCode(t, sendBack(ravi, "Add a test"), codes.FailedPrecondition) // not in review
	mustMove(t, tracker, meera, key, inReview)
	if got := notificationsOf(t, tracker, ravi); !slices.Equal(got, []string{"review_requested CHK-1"}) {
		t.Errorf("Ravi got %v", got)
	}
	mine, err := tracker.ListMyTasks(as(ravi), &trackerv1.ListMyTasksRequest{})
	if err != nil || len(mine.GetToReview()) != 1 {
		t.Errorf("to review: %v, %v", mine, err)
	}
	wantCode(t, sendBack(ravi, " "), codes.InvalidArgument)
	wantCode(t, sendBack(meera, "Fine"), codes.PermissionDenied)
	_, err = tracker.RequestChanges(bot(), &trackerv1.RequestChangesRequest{Task: key, Note: "No"})
	wantCode(t, err, codes.PermissionDenied)
	wantCode(t, sendBack(ravi, "Add a test"), codes.OK)
	if last := lastActivity(t, tracker, key); last.GetType() != "changes_requested" || last.GetData()["note"] != "Add a test" {
		t.Errorf("got %v", last)
	}

	mustMove(t, tracker, meera, key, inReview)
	if _, err := tracker.ApproveTask(as(ravi), &trackerv1.ApproveTaskRequest{Task: key, Note: "Lovely tests"}); err != nil {
		t.Fatal(err)
	}
	want := []string{"approved CHK-1", "changes_requested CHK-1", "handoff CHK-1"}
	if got := notificationsOf(t, tracker, meera); !slices.Equal(got, want) {
		t.Errorf("Meera got %v", got)
	}
	list, err := tracker.ListNotifications(as(meera), &trackerv1.ListNotificationsRequest{})
	if err != nil {
		t.Fatal(err)
	}
	newest := list.GetNotifications()[0]
	if list.GetUnread() != 3 || newest.GetText() != "Lovely tests" || newest.GetPoints() != 20 || newest.GetActor().GetName() != "Ravi" {
		t.Errorf("got %v", list) // 20 points: no estimate, and not the first try
	}

	read := func(caller string, ids ...string) {
		t.Helper()
		_, err := tracker.MarkNotificationsRead(as(caller), &trackerv1.MarkNotificationsReadRequest{NotificationIds: ids})
		wantCode(t, err, codes.OK)
	}
	unread := func() uint32 {
		list, _ := tracker.ListNotifications(as(meera), &trackerv1.ListNotificationsRequest{})
		return list.GetUnread()
	}
	read(ravi, newest.GetNotificationId()) // not his, so nothing happens
	if unread() != 3 {
		t.Error("someone else marked her notification")
	}
	read(meera, newest.GetNotificationId())
	if unread() != 2 {
		t.Errorf("%d unread, want 2", unread())
	}
	read(meera)
	if unread() != 0 {
		t.Errorf("%d unread, want 0", unread())
	}
}

func TestCommentsNotifyTheRightPeople(t *testing.T) {
	tracker, _ := setupProject(t)
	key := createTask(t, tracker, "Dark mode").GetKey()
	mustHandoff(t, tracker, key, meera)
	comment := func(caller, body string, visibility trackerv1.CommentVisibility, mentions ...string) {
		t.Helper()
		_, err := tracker.AddComment(as(caller), &trackerv1.AddCommentRequest{
			Task: key, Body: body, Visibility: visibility, MentionedMemberIds: mentions,
		})
		wantCode(t, err, codes.OK)
	}
	comment(ravi, "@Meera look", 0, meera)
	comment(ravi, "One more thing", 0)
	comment(ravi, "She is new", trackerv1.CommentVisibility_COMMENT_VISIBILITY_INTERNAL) // she must not see it
	comment(meera, "Done", 0)                                                            // not about herself
	want := []string{"comment CHK-1", "mention CHK-1", "handoff CHK-1"}
	if got := notificationsOf(t, tracker, meera); !slices.Equal(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}

func TestProgress(t *testing.T) {
	tracker, _ := setupProject(t)
	of := func(member string) *trackerv1.Progress {
		t.Helper()
		response, err := tracker.GetMyProgress(as(member), &trackerv1.GetMyProgressRequest{})
		if err != nil {
			t.Fatal(err)
		}
		return response.GetProgress()
	}
	if p := of(meera); p.GetLevel() != 1 || p.GetPoints() != 0 || len(p.GetWeeks()) != 12 || len(p.GetBadges()) != 8 {
		t.Errorf("at the start: %v", p)
	}
	for range 2 {
		_, err := tracker.CreateTask(as(ravi), &trackerv1.CreateTaskRequest{
			ProjectKey: "CHK", Title: "Task", Estimate: 3, DueDate: "2999-01-01",
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	finish(t, tracker, "CHK-1", "Great")
	if p := of(meera); p.GetPoints() != 40 || p.GetStreakWeeks() != 1 || p.GetTasksFinished() != 1 || p.GetBadges()[0].GetProgress() != 1 {
		t.Errorf("after one task: %v", p) // 30 for the size, 5 for the first try, 5 for being on time
	}
	if p := of(ravi); p.GetPoints() != 5 || p.GetTasksReviewed() != 1 {
		t.Errorf("the reviewer: %v", p)
	}

	// A task that comes back does not count until it is finished again.
	mustMove(t, tracker, ravi, "CHK-1", inProgress)
	if p := of(meera); p.GetPoints() != 0 {
		t.Errorf("after reopening: %v", p)
	}

	// Approving your own work earns nothing.
	_, err := tracker.AddProjectMember(as(asha), &trackerv1.AddProjectMemberRequest{
		ProjectKey: "CHK", MemberId: ravi, Role: trackerv1.ProjectRole_PROJECT_ROLE_DEVELOPER,
	})
	wantCode(t, err, codes.OK)
	mustHandoff(t, tracker, "CHK-2", ravi)
	mustMove(t, tracker, ravi, "CHK-2", inReview)
	if _, err := tracker.ApproveTask(as(ravi), &trackerv1.ApproveTaskRequest{Task: "CHK-2"}); err != nil {
		t.Fatal(err)
	}
	if p := of(ravi); p.GetPoints() != 5 {
		t.Errorf("own approval: %v", p)
	}

	mustMove(t, tracker, meera, "CHK-1", inReview)
	if _, err := tracker.ApproveTask(as(ravi), &trackerv1.ApproveTaskRequest{Task: "CHK-1", Note: "Second time lucky"}); err != nil {
		t.Fatal(err)
	}
	team, err := tracker.GetTeamProgress(as(meera), &trackerv1.GetTeamProgressRequest{ProjectKey: "CHK"})
	if err != nil {
		t.Fatal(err)
	}
	weeks := team.GetWeeks()
	if weeks[len(weeks)-1].GetTasks() != 2 || team.GetGoal() != 1 || len(team.GetFinished()) != 2 ||
		team.GetKudos()[0].GetText() != "Second time lucky" || team.GetKudos()[0].GetTo().GetName() != "Meera" {
		t.Errorf("got %v", team)
	}
	_, err = tracker.GetTeamProgress(as(nobody), &trackerv1.GetTeamProgressRequest{ProjectKey: "CHK"})
	wantCode(t, err, codes.NotFound)
}

package service

import (
	"slices"
	"strings"
	"testing"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/types/known/timestamppb"

	trackerv1 "forge/tracker/gen/forge/tracker/v1"
)

func TestRemindersBelongToOnePerson(t *testing.T) {
	tracker, _ := setupProject(t)
	in := func(d time.Duration) *timestamppb.Timestamp { return timestamppb.New(time.Now().Add(d)) }
	create := func(text string, at *timestamppb.Timestamp) (*trackerv1.Reminder, error) {
		response, err := tracker.CreateReminder(as(meera), &trackerv1.CreateReminderRequest{Text: text, RemindAt: at})
		return response.GetReminder(), err
	}
	texts := func(who string) []string {
		t.Helper()
		list, err := tracker.ListReminders(as(who), &trackerv1.ListRemindersRequest{})
		if err != nil {
			t.Fatal(err)
		}
		var result []string
		for _, r := range list.GetReminders() {
			result = append(result, r.GetText())
		}
		return result
	}

	later, err := create("Prepare the demo", in(48*time.Hour))
	wantCode(t, err, codes.OK)
	_, err = create(" Call Ravi ", in(time.Hour))
	wantCode(t, err, codes.OK)
	if got := texts(meera); !slices.Equal(got, []string{"Call Ravi", "Prepare the demo"}) {
		t.Errorf("got %v", got)
	}
	for _, bad := range []struct {
		text string
		at   *timestamppb.Timestamp
	}{{" ", in(time.Hour)}, {strings.Repeat("a", 201), in(time.Hour)}, {"Late", in(-time.Hour)}, {"Never", nil}} {
		_, err := create(bad.text, bad.at)
		wantCode(t, err, codes.InvalidArgument)
	}

	// Not even an admin sees or changes them.
	update := func(who string, request *trackerv1.UpdateReminderRequest) (*trackerv1.Reminder, error) {
		request.ReminderId = later.GetReminderId()
		response, err := tracker.UpdateReminder(as(who), request)
		return response.GetReminder(), err
	}
	yes, no := true, false
	if got := texts(asha); got != nil {
		t.Errorf("the admin sees %v", got)
	}
	_, err = update(asha, &trackerv1.UpdateReminderRequest{Done: &yes})
	wantCode(t, err, codes.NotFound)
	_, err = tracker.DeleteReminder(as(asha), &trackerv1.DeleteReminderRequest{ReminderId: later.GetReminderId()})
	wantCode(t, err, codes.NotFound)

	// Done and back again. The time and the text stay.
	_, err = update(meera, &trackerv1.UpdateReminderRequest{Done: &yes})
	wantCode(t, err, codes.OK)
	if got := texts(meera); !slices.Equal(got, []string{"Call Ravi"}) {
		t.Errorf("got %v", got)
	}
	back, err := update(meera, &trackerv1.UpdateReminderRequest{Done: &no})
	wantCode(t, err, codes.OK)
	if back.GetText() != "Prepare the demo" || !back.GetRemindAt().AsTime().Equal(later.GetRemindAt().AsTime().Truncate(time.Microsecond)) {
		t.Errorf("got %v, want %v", back, later)
	}

	// A new time changes the order. A time that is over is refused.
	_, err = update(meera, &trackerv1.UpdateReminderRequest{RemindAt: in(time.Minute)})
	wantCode(t, err, codes.OK)
	if got := texts(meera); !slices.Equal(got, []string{"Prepare the demo", "Call Ravi"}) {
		t.Errorf("got %v", got)
	}
	_, err = update(meera, &trackerv1.UpdateReminderRequest{RemindAt: in(-time.Hour)})
	wantCode(t, err, codes.InvalidArgument)

	_, err = tracker.DeleteReminder(as(meera), &trackerv1.DeleteReminderRequest{ReminderId: later.GetReminderId()})
	wantCode(t, err, codes.OK)
	if got := texts(meera); !slices.Equal(got, []string{"Call Ravi"}) {
		t.Errorf("got %v", got)
	}
}

package service

import (
	"context"
	"errors"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/timestamppb"

	trackerv1 "forge/tracker/gen/forge/tracker/v1"
	"forge/tracker/internal/store"
)

const (
	maxReminderLength = 200
	maxReminders      = 200
)

func (t *Tracker) ListReminders(
	ctx context.Context, _ *trackerv1.ListRemindersRequest,
) (*trackerv1.ListRemindersResponse, error) {
	_, callerID, err := callerOf(ctx)
	if err != nil {
		return nil, err
	}
	reminders, err := t.store.Reminders(ctx, callerID)
	if err != nil {
		return nil, databaseError(err)
	}
	response := &trackerv1.ListRemindersResponse{}
	for _, reminder := range reminders {
		response.Reminders = append(response.Reminders, reminderToProto(reminder))
	}
	return response, nil
}

func (t *Tracker) CreateReminder(
	ctx context.Context, request *trackerv1.CreateReminderRequest,
) (*trackerv1.CreateReminderResponse, error) {
	_, callerID, err := callerOf(ctx)
	if err != nil {
		return nil, err
	}
	text, err := shortText(request.GetText(), "text", maxReminderLength)
	if err != nil {
		return nil, err
	}
	remindAt, err := inTheFuture(request.GetRemindAt())
	if err != nil {
		return nil, err
	}
	open, err := t.store.Reminders(ctx, callerID)
	if err != nil {
		return nil, databaseError(err)
	}
	if len(open) >= maxReminders {
		return nil, status.Errorf(codes.FailedPrecondition, "you already have %d reminders, finish some first", len(open))
	}
	reminder, err := t.store.CreateReminder(ctx, callerID, store.Reminder{Text: text, RemindAt: remindAt})
	if err != nil {
		return nil, databaseError(err)
	}
	return &trackerv1.CreateReminderResponse{Reminder: reminderToProto(reminder)}, nil
}

func (t *Tracker) UpdateReminder(
	ctx context.Context, request *trackerv1.UpdateReminderRequest,
) (*trackerv1.UpdateReminderResponse, error) {
	_, callerID, err := callerOf(ctx)
	if err != nil {
		return nil, err
	}
	id, err := parseID(request.GetReminderId(), "reminder ID")
	if err != nil {
		return nil, err
	}
	changes := store.ReminderChanges{Done: request.Done}
	if request.Text != nil {
		text, err := shortText(request.GetText(), "text", maxReminderLength)
		if err != nil {
			return nil, err
		}
		changes.Text = &text
	}
	if request.GetRemindAt() != nil {
		remindAt, err := inTheFuture(request.GetRemindAt())
		if err != nil {
			return nil, err
		}
		changes.RemindAt = &remindAt
	}
	reminder, err := t.store.UpdateReminder(ctx, callerID, id, changes)
	if err != nil {
		return nil, reminderError(err)
	}
	return &trackerv1.UpdateReminderResponse{Reminder: reminderToProto(reminder)}, nil
}

func (t *Tracker) DeleteReminder(
	ctx context.Context, request *trackerv1.DeleteReminderRequest,
) (*trackerv1.DeleteReminderResponse, error) {
	_, callerID, err := callerOf(ctx)
	if err != nil {
		return nil, err
	}
	id, err := parseID(request.GetReminderId(), "reminder ID")
	if err != nil {
		return nil, err
	}
	if err := t.store.DeleteReminder(ctx, callerID, id); err != nil {
		return nil, reminderError(err)
	}
	return &trackerv1.DeleteReminderResponse{}, nil
}

// inTheFuture allows one minute, because clocks differ and typing takes time.
func inTheFuture(at *timestamppb.Timestamp) (time.Time, error) {
	if at.CheckValid() != nil || at.AsTime().Before(time.Now().Add(-time.Minute)) {
		return time.Time{}, status.Error(codes.InvalidArgument, "choose a time in the future")
	}
	return at.AsTime(), nil
}

func reminderError(err error) error {
	if errors.Is(err, store.ErrNotFound) {
		return status.Error(codes.NotFound, "this reminder does not exist any more")
	}
	return databaseError(err)
}

func reminderToProto(r store.Reminder) *trackerv1.Reminder {
	return &trackerv1.Reminder{ReminderId: r.ID.String(), Text: r.Text, RemindAt: timestamppb.New(r.RemindAt)}
}

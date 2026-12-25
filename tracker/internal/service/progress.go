package service

import (
	"context"
	"time"

	"github.com/google/uuid"
	"google.golang.org/protobuf/types/known/timestamppb"

	trackerv1 "forge/tracker/gen/forge/tracker/v1"
	"forge/tracker/internal/progress"
)

const (
	teamWeeks = 8
	justNow   = 14 * 24 * time.Hour
)

func (t *Tracker) ListNotifications(
	ctx context.Context, _ *trackerv1.ListNotificationsRequest,
) (*trackerv1.ListNotificationsResponse, error) {
	caller, callerID, err := callerOf(ctx)
	if err != nil {
		return nil, err
	}
	notifications, unread, err := t.store.Notifications(ctx, callerID, caller.IsAdmin)
	if err != nil {
		return nil, databaseError(err)
	}
	// Points are always counted from the tasks, so this number and the one on
	// the progress page cannot disagree.
	finished, err := t.store.Finished(ctx, callerID)
	if err != nil {
		return nil, databaseError(err)
	}
	points := map[string]uint32{}
	for _, task := range finished {
		points[task.Key] = uint32(task.Points(t.zone))
	}

	response := &trackerv1.ListNotificationsResponse{Unread: uint32(unread)}
	for _, n := range notifications {
		result := &trackerv1.Notification{
			NotificationId: n.ID.String(), Type: n.Type, Actor: optionalPerson(n.Actor),
			TaskKey: n.TaskKey, TaskTitle: n.TaskTitle, Text: n.Text,
			Read: n.Read, CreatedAt: timestamppb.New(n.CreatedAt),
		}
		if n.Type == "approved" {
			result.Points = points[n.TaskKey]
		}
		response.Notifications = append(response.Notifications, result)
	}
	return response, nil
}

func (t *Tracker) MarkNotificationsRead(
	ctx context.Context, request *trackerv1.MarkNotificationsReadRequest,
) (*trackerv1.MarkNotificationsReadResponse, error) {
	_, callerID, err := callerOf(ctx)
	if err != nil {
		return nil, err
	}
	var ids []uuid.UUID
	for _, text := range request.GetNotificationIds() {
		id, err := parseID(text, "notification ID")
		if err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	if err := t.store.MarkRead(ctx, callerID, ids); err != nil {
		return nil, databaseError(err)
	}
	return &trackerv1.MarkNotificationsReadResponse{}, nil
}

func (t *Tracker) GetMyProgress(
	ctx context.Context, _ *trackerv1.GetMyProgressRequest,
) (*trackerv1.GetMyProgressResponse, error) {
	_, callerID, err := callerOf(ctx)
	if err != nil {
		return nil, err
	}
	finished, err := t.store.Finished(ctx, callerID)
	if err != nil {
		return nil, databaseError(err)
	}
	reviews, err := t.store.Reviews(ctx, callerID)
	if err != nil {
		return nil, databaseError(err)
	}

	p := progress.Of(finished, reviews, time.Now(), t.zone)
	result := &trackerv1.Progress{
		Points: uint32(p.Points), Level: uint32(p.Level), LevelName: p.LevelName,
		LevelFrom: uint32(p.LevelFrom), LevelTo: uint32(p.LevelTo),
		StreakWeeks: uint32(p.Streak), BestStreakWeeks: uint32(p.BestStreak),
		TasksFinished: uint32(len(finished)), TasksReviewed: uint32(len(reviews)),
		Weeks: weeksToProto(p.Weeks),
	}
	for _, badge := range p.Badges {
		result.Badges = append(result.Badges, &trackerv1.Badge{
			Code: badge.Code, Name: badge.Name, Description: badge.Description,
			Progress: uint32(badge.Progress), Goal: uint32(badge.Goal),
		})
	}
	for _, task := range p.Recent {
		result.Recent = append(result.Recent, &trackerv1.EarnedPoints{
			TaskKey: task.Key, TaskTitle: task.Title, Points: uint32(task.Points(t.zone)),
			FirstTry: task.FirstTry, OnTime: task.OnTime(t.zone), FinishedAt: timestamppb.New(task.ApprovedAt),
		})
	}
	return &trackerv1.GetMyProgressResponse{Progress: result}, nil
}

func (t *Tracker) GetTeamProgress(
	ctx context.Context, request *trackerv1.GetTeamProgressRequest,
) (*trackerv1.GetTeamProgressResponse, error) {
	project, _, err := t.projectAccess(ctx, request.GetProjectKey())
	if err != nil {
		return nil, err
	}
	now := time.Now()
	finished, err := t.store.FinishedSince(ctx, project.ID, now.AddDate(0, 0, -7*teamWeeks))
	if err != nil {
		return nil, databaseError(err)
	}
	latest, err := t.store.JustFinished(ctx, project.ID, now.Add(-justNow))
	if err != nil {
		return nil, databaseError(err)
	}
	kudos, err := t.store.LatestKudos(ctx, project.ID)
	if err != nil {
		return nil, databaseError(err)
	}

	weeks, goal := progress.Team(finished, teamWeeks, now, t.zone)
	response := &trackerv1.GetTeamProgressResponse{
		Weeks: weeksToProto(weeks), Goal: uint32(goal), Finished: tasksToProto(latest),
	}
	for _, k := range kudos {
		response.Kudos = append(response.Kudos, &trackerv1.Kudos{
			From: personToProto(k.From), To: personToProto(k.To), TaskKey: k.TaskKey, Text: k.Text,
		})
	}
	return response, nil
}

func weeksToProto(weeks []progress.Week) []*trackerv1.Week {
	var result []*trackerv1.Week
	for _, week := range weeks {
		result = append(result, &trackerv1.Week{
			StartsOn: week.StartsOn, Points: uint32(week.Points), Tasks: uint32(week.Tasks),
		})
	}
	return result
}

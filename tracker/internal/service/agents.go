package service

import (
	"context"
	"errors"
	"regexp"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	trackerv1 "forge/tracker/gen/forge/tracker/v1"
	"forge/tracker/internal/logging"
	"forge/tracker/internal/store"
)

var agentPattern = regexp.MustCompile(`^[a-z]{1,20}$`)

var runStateNames = map[trackerv1.AgentRunState]string{
	trackerv1.AgentRunState_AGENT_RUN_STATE_RUNNING: "running",
	trackerv1.AgentRunState_AGENT_RUN_STATE_DONE:    "done",
	trackerv1.AgentRunState_AGENT_RUN_STATE_SKIPPED: "skipped",
	trackerv1.AgentRunState_AGENT_RUN_STATE_FAILED:  "failed",
}

// agentOnly refuses people: nobody may write into the log of the agents.
func agentOnly(ctx context.Context) error {
	caller, _, err := callerOf(ctx)
	if err == nil && !caller.IsAgent() {
		return status.Error(codes.PermissionDenied, "only Forge's own agents can do this")
	}
	return err
}

// overview is for those who look after a project.
func (t *Tracker) overview(ctx context.Context, projectKey string) (store.Project, error) {
	project, can, err := t.projectAccess(ctx, projectKey)
	if err == nil && !can.manage && !can.advise {
		err = status.Error(codes.PermissionDenied, "only mentors of this project can see this")
	}
	return project, err
}

func (t *Tracker) ListProjectActivity(
	ctx context.Context, request *trackerv1.ListProjectActivityRequest,
) (*trackerv1.ListProjectActivityResponse, error) {
	project, err := t.overview(ctx, request.GetProjectKey())
	if err != nil {
		return nil, err
	}
	list, err := t.store.ProjectActivities(ctx, project.ID, request.GetSince().AsTime())
	if err != nil {
		return nil, databaseError(err)
	}
	response := &trackerv1.ListProjectActivityResponse{}
	for _, item := range list {
		response.Activities = append(response.Activities, &trackerv1.ProjectActivity{
			TaskKey: item.TaskKey, TaskTitle: item.TaskTitle, Activity: activityToProto(item.Activity),
		})
	}
	return response, nil
}

func (t *Tracker) StartAgentRun(
	ctx context.Context, request *trackerv1.StartAgentRunRequest,
) (*trackerv1.StartAgentRunResponse, error) {
	if err := agentOnly(ctx); err != nil {
		return nil, err
	}
	if !agentPattern.MatchString(request.GetAgent()) || request.GetTriggerId() == "" {
		return nil, status.Error(codes.InvalidArgument, "agent and trigger_id are required")
	}
	project, _, err := t.projectAccess(ctx, request.GetProjectKey())
	if err != nil {
		return nil, err
	}
	var taskID *uuid.UUID
	if request.GetTaskKey() != "" {
		task, _, _, err := t.findTask(ctx, request.GetTaskKey())
		if err != nil {
			return nil, err
		}
		taskID = &task.ID
	}
	id, isNew, err := t.store.StartAgentRun(ctx, request.GetAgent(), request.GetTriggerId(),
		project.ID, taskID, logging.CorrelationID(ctx))
	if err != nil {
		return nil, databaseError(err)
	}
	if !isNew {
		return &trackerv1.StartAgentRunResponse{AlreadyDone: true}, nil
	}
	return &trackerv1.StartAgentRunResponse{RunId: id.String()}, nil
}

func (t *Tracker) FinishAgentRun(
	ctx context.Context, request *trackerv1.FinishAgentRunRequest,
) (*trackerv1.FinishAgentRunResponse, error) {
	if err := agentOnly(ctx); err != nil {
		return nil, err
	}
	id, err := parseID(request.GetRunId(), "run ID")
	if err != nil {
		return nil, err
	}
	state, ok := runStateNames[request.GetState()]
	if !ok || state == "running" {
		return nil, status.Error(codes.InvalidArgument, "state must be done, skipped or failed")
	}
	run := store.AgentRun{ID: id, State: state, Summary: request.GetSummary(), Model: request.GetModel()}
	for _, step := range request.GetSteps() {
		run.Steps = append(run.Steps, store.AgentStep{
			Name: step.GetName(), Input: step.GetInput(), Output: step.GetOutput(),
			Failed: step.GetFailed(), Milliseconds: step.GetMilliseconds(),
		})
	}
	err = t.store.FinishAgentRun(ctx, run)
	if errors.Is(err, store.ErrNotFound) {
		return nil, status.Error(codes.NotFound, "no such run, or it has finished")
	}
	if err != nil {
		return nil, databaseError(err)
	}
	return &trackerv1.FinishAgentRunResponse{}, nil
}

func (t *Tracker) ListAgentRuns(
	ctx context.Context, request *trackerv1.ListAgentRunsRequest,
) (*trackerv1.ListAgentRunsResponse, error) {
	project, err := t.overview(ctx, request.GetProjectKey())
	if err != nil {
		return nil, err
	}
	limit := defaultPageSize
	if request.GetLimit() > 0 {
		limit = int(min(request.GetLimit(), maxPageSize))
	}
	runs, err := t.store.AgentRuns(ctx, project.ID, request.GetAgent(), limit)
	if err != nil {
		return nil, databaseError(err)
	}
	response := &trackerv1.ListAgentRunsResponse{}
	for _, run := range runs {
		response.Runs = append(response.Runs, runToProto(run))
	}
	return response, nil
}

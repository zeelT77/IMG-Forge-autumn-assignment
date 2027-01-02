package service

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	trackerv1 "forge/tracker/gen/forge/tracker/v1"
	"forge/tracker/internal/store"
)

const (
	defaultPageSize = 50
	maxPageSize     = 100
)

// The states between which an assigned developer may move their own task.
var developerStates = []string{"todo", "in_progress", "in_review", "blocked"}

// ---- Create and read ----

func (t *Tracker) CreateTask(
	ctx context.Context, request *trackerv1.CreateTaskRequest,
) (*trackerv1.CreateTaskResponse, error) {
	_, callerID, err := callerOf(ctx)
	if err != nil {
		return nil, err
	}
	project, access, err := t.projectAccess(ctx, request.GetProjectKey())
	if err != nil {
		return nil, err
	}
	if !access.manage {
		return nil, status.Error(codes.PermissionDenied, "only mentors of this project can create tasks")
	}
	if err := notArchived(project); err != nil {
		return nil, err
	}
	title := strings.TrimSpace(request.GetTitle())
	if title == "" {
		return nil, status.Error(codes.InvalidArgument, "title is required")
	}

	priority, taskType := request.GetPriority(), request.GetType()
	if priority == trackerv1.TaskPriority_TASK_PRIORITY_UNSPECIFIED {
		priority = trackerv1.TaskPriority_TASK_PRIORITY_MEDIUM
	}
	if taskType == trackerv1.TaskType_TASK_TYPE_UNSPECIFIED {
		taskType = trackerv1.TaskType_TASK_TYPE_FEATURE
	}
	priorityName, ok := priorityNames[priority]
	if !ok {
		return nil, status.Error(codes.InvalidArgument, "unknown priority")
	}
	typeName, ok := typeNames[taskType]
	if !ok {
		return nil, status.Error(codes.InvalidArgument, "unknown type")
	}

	plan, err := t.checkPlan(ctx, project, planRequest{
		dueDate: &request.DueDate, estimate: &request.Estimate, milestoneID: &request.MilestoneId,
		labels: &trackerv1.LabelIds{LabelIds: request.GetLabelIds()},
	})
	if err != nil {
		return nil, err
	}

	t.rememberCaller(ctx, callerID)
	task, err := t.store.CreateTask(ctx, project.ID, store.Task{
		Title:              title,
		Description:        request.GetDescription(),
		AcceptanceCriteria: request.GetAcceptanceCriteria(),
		Priority:           priorityName,
		Type:               typeName,
		CreatedBy:          store.Person{ID: callerID},
		DueDate:            *plan.dueDate,
		Estimate:           *plan.estimate,
		Milestone:          plan.milestone,
		Labels:             plan.labels,
	})
	if err != nil {
		return nil, databaseError(err)
	}
	return &trackerv1.CreateTaskResponse{Task: taskToProto(task)}, nil
}

func (t *Tracker) GetTask(
	ctx context.Context, request *trackerv1.GetTaskRequest,
) (*trackerv1.GetTaskResponse, error) {
	task, _, access, err := t.findTask(ctx, request.GetTask())
	if err != nil {
		return nil, err
	}
	comments, err := t.store.Comments(ctx, task.ID, access.manage || access.advise)
	if err != nil {
		return nil, databaseError(err)
	}
	timeline, err := t.store.Timeline(ctx, task.ID)
	if err != nil {
		return nil, databaseError(err)
	}
	checklist, err := t.store.Checklist(ctx, task.ID)
	if err != nil {
		return nil, databaseError(err)
	}
	blockers, err := t.store.Blockers(ctx, task.ID)
	if err != nil {
		return nil, databaseError(err)
	}
	blocks, err := t.store.Blocks(ctx, task.ID)
	if err != nil {
		return nil, databaseError(err)
	}

	response := &trackerv1.GetTaskResponse{
		Task: taskToProto(task), BlockedBy: tasksToProto(blockers), Blocks: tasksToProto(blocks),
	}
	for _, item := range checklist {
		response.Checklist = append(response.Checklist, itemToProto(item))
	}
	for _, comment := range comments {
		response.Comments = append(response.Comments, commentToProto(comment))
	}
	for _, activity := range timeline {
		response.Timeline = append(response.Timeline, activityToProto(activity))
	}
	return response, nil
}

func (t *Tracker) ListTasks(
	ctx context.Context, request *trackerv1.ListTasksRequest,
) (*trackerv1.ListTasksResponse, error) {
	project, _, err := t.projectAccess(ctx, request.GetProjectKey())
	if err != nil {
		return nil, err
	}

	filter := store.TaskFilter{}
	if state := request.GetState(); state != trackerv1.TaskState_TASK_STATE_UNSPECIFIED {
		var ok bool
		if filter.State, ok = stateNames[state]; !ok {
			return nil, status.Error(codes.InvalidArgument, "unknown state")
		}
	}
	if priority := request.GetPriority(); priority != trackerv1.TaskPriority_TASK_PRIORITY_UNSPECIFIED {
		var ok bool
		if filter.Priority, ok = priorityNames[priority]; !ok {
			return nil, status.Error(codes.InvalidArgument, "unknown priority")
		}
	}
	if request.GetAssigneeId() != "" {
		id, err := uuid.Parse(request.GetAssigneeId())
		if err != nil {
			return nil, status.Error(codes.InvalidArgument, "assignee_id must be a UUID")
		}
		filter.AssigneeID = &id
	}
	if token := request.GetPageToken(); token != "" {
		after, err := strconv.ParseInt(token, 10, 32)
		if err != nil {
			return nil, status.Error(codes.InvalidArgument, "bad page_token")
		}
		filter.After = int32(after)
	}
	pageSize := defaultPageSize
	if request.GetPageSize() > 0 {
		pageSize = int(min(request.GetPageSize(), maxPageSize))
	}

	// Ask for one more than needed, to know whether there is another page.
	filter.Limit = pageSize + 1
	tasks, err := t.store.Tasks(ctx, project.ID, filter)
	if err != nil {
		return nil, databaseError(err)
	}
	response := &trackerv1.ListTasksResponse{}
	if len(tasks) > pageSize {
		tasks = tasks[:pageSize]
		response.NextPageToken = strconv.Itoa(int(tasks[pageSize-1].Number))
	}
	response.Tasks = tasksToProto(tasks)
	return response, nil
}

func (t *Tracker) ListMyTasks(
	ctx context.Context, _ *trackerv1.ListMyTasksRequest,
) (*trackerv1.ListMyTasksResponse, error) {
	_, callerID, err := callerOf(ctx)
	if err != nil {
		return nil, err
	}
	tasks, err := t.store.OpenTasksOf(ctx, callerID)
	if err != nil {
		return nil, databaseError(err)
	}
	toReview, err := t.store.TasksToReview(ctx, callerID)
	if err != nil {
		return nil, databaseError(err)
	}
	return &trackerv1.ListMyTasksResponse{Tasks: tasksToProto(tasks), ToReview: tasksToProto(toReview)}, nil
}

func (t *Tracker) SearchTasks(
	ctx context.Context, request *trackerv1.SearchTasksRequest,
) (*trackerv1.SearchTasksResponse, error) {
	caller, callerID, err := callerOf(ctx)
	if err != nil {
		return nil, err
	}
	query := strings.TrimSpace(request.GetQuery())
	if query == "" {
		return nil, status.Error(codes.InvalidArgument, "query is required")
	}
	projectKey := normalizeKey(request.GetProjectKey())
	if projectKey != "" {
		if _, _, err := t.projectAccess(ctx, projectKey); err != nil {
			return nil, err
		}
	}
	tasks, err := t.store.SearchTasks(ctx, query, projectKey, callerID, caller.IsAdmin)
	if err != nil {
		return nil, databaseError(err)
	}
	return &trackerv1.SearchTasksResponse{Tasks: tasksToProto(tasks)}, nil
}

// ---- Change ----

func (t *Tracker) UpdateTask(
	ctx context.Context, request *trackerv1.UpdateTaskRequest,
) (*trackerv1.UpdateTaskResponse, error) {
	// 1. Check that the new values make sense.
	var newState, newPriority, newType string
	var ok bool
	if request.State != nil {
		if newState, ok = stateNames[request.GetState()]; !ok {
			return nil, status.Error(codes.InvalidArgument, "unknown state")
		}
	}
	if request.Priority != nil {
		if newPriority, ok = priorityNames[request.GetPriority()]; !ok {
			return nil, status.Error(codes.InvalidArgument, "unknown priority")
		}
	}
	if request.Type != nil {
		if newType, ok = typeNames[request.GetType()]; !ok {
			return nil, status.Error(codes.InvalidArgument, "unknown type")
		}
	}
	title := strings.TrimSpace(request.GetTitle())
	if request.Title != nil && title == "" {
		return nil, status.Error(codes.InvalidArgument, "title cannot be empty")
	}
	onlyState := request.Title == nil && request.Description == nil &&
		request.AcceptanceCriteria == nil && request.Priority == nil && request.Type == nil &&
		request.DueDate == nil && request.Estimate == nil && request.MilestoneId == nil &&
		request.ReviewerId == nil && request.Labels == nil

	// 2. Find the project, to check the parts that belong to it.
	_, project, _, err := t.findTask(ctx, request.GetTask())
	if err != nil {
		return nil, err
	}
	plan, err := t.checkPlan(ctx, project, planRequest{
		dueDate: request.DueDate, estimate: request.Estimate, milestoneID: request.MilestoneId,
		reviewerID: request.ReviewerId, labels: request.Labels,
	})
	if err != nil {
		return nil, err
	}
	reviewers, err := t.mentorIDs(ctx, project)
	if err != nil {
		return nil, err
	}

	// 3. Change the task while it is locked.
	task, err := t.changeTask(ctx, request.GetTask(), request.ExpectedVersion,
		func(task *store.Task, can access, callerID uuid.UUID) ([]store.Change, error) {
			if !can.manage {
				isAssignee := task.Assignee != nil && task.Assignee.ID == callerID
				if !isAssignee || !onlyState {
					return nil, status.Error(codes.PermissionDenied,
						"developers can only move the tasks assigned to them")
				}
			}

			var changes []store.Change
			if request.State != nil && newState != task.State {
				if err := checkMove(task, newState, can); err != nil {
					return nil, err
				}
				change := fromTo("state_changed", task.State, newState)
				task.State = newState
				if newState == "in_review" {
					change.Notify = askForReview(task, reviewers)
				}
				changes = append(changes, change)
			}
			if request.Priority != nil && newPriority != task.Priority {
				changes = append(changes, fromTo("priority_changed", task.Priority, newPriority))
				task.Priority = newPriority
			}
			if request.Type != nil && newType != task.Type {
				changes = append(changes, fromTo("type_changed", task.Type, newType))
				task.Type = newType
			}
			changes = append(changes, plan.apply(task)...)

			var edited []string
			edit := func(name string, isSet bool, field *string, value string) {
				if isSet && *field != value {
					*field = value
					edited = append(edited, name)
				}
			}
			edit("title", request.Title != nil, &task.Title, title)
			edit("description", request.Description != nil, &task.Description, request.GetDescription())
			edit("acceptance criteria", request.AcceptanceCriteria != nil,
				&task.AcceptanceCriteria, request.GetAcceptanceCriteria())
			if len(edited) > 0 {
				changes = append(changes, store.Change{
					Type: "edited", Data: map[string]string{"fields": strings.Join(edited, ", ")},
				})
			}
			return changes, nil
		})
	if err != nil {
		return nil, err
	}
	return &trackerv1.UpdateTaskResponse{Task: taskToProto(task)}, nil
}

// checkMove decides whether a task may go to a new state.
func checkMove(task *store.Task, newState string, can access) error {
	if newState == "done" {
		return status.Error(codes.FailedPrecondition,
			"a mentor must approve the task to move it to Done")
	}
	if newState == "in_review" && task.Assignee == nil {
		return status.Error(codes.FailedPrecondition, "hand the task to a developer before review")
	}
	if can.manage {
		return nil
	}
	fromOK := task.State == "backlog" || slices.Contains(developerStates, task.State)
	if !fromOK || !slices.Contains(developerStates, newState) {
		return status.Errorf(codes.PermissionDenied,
			"only mentors can move a task from %s to %s", task.State, newState)
	}
	return nil
}

func (t *Tracker) SubmitForReview(
	ctx context.Context, request *trackerv1.SubmitForReviewRequest,
) (*trackerv1.SubmitForReviewResponse, error) {
	_, project, _, err := t.findTask(ctx, request.GetTask())
	if err != nil {
		return nil, err
	}
	reviewers, err := t.mentorIDs(ctx, project)
	if err != nil {
		return nil, err
	}
	task, err := t.changeTask(ctx, request.GetTask(), request.ExpectedVersion,
		func(task *store.Task, can access, callerID uuid.UUID) ([]store.Change, error) {
			isAssignee := task.Assignee != nil && task.Assignee.ID == callerID
			if !can.manage && !isAssignee {
				return nil, status.Error(codes.PermissionDenied,
					"only the assigned developer can submit this task for review")
			}
			switch task.State {
			case "in_review":
				return nil, status.Error(codes.FailedPrecondition, "the task is already in review")
			case "done", "cancelled":
				return nil, status.Errorf(codes.FailedPrecondition, "the task is already %s", task.State)
			}
			// The same rules as moving the card on the board.
			if err := checkMove(task, "in_review", can); err != nil {
				return nil, err
			}
			change := fromTo("state_changed", task.State, "in_review")
			task.State = "in_review"
			change.Notify = askForReview(task, reviewers)
			return []store.Change{change}, nil
		})
	if err != nil {
		return nil, err
	}
	return &trackerv1.SubmitForReviewResponse{Task: taskToProto(task)}, nil
}

func (t *Tracker) HandoffTask(
	ctx context.Context, request *trackerv1.HandoffTaskRequest,
) (*trackerv1.HandoffTaskResponse, error) {
	if err := person(ctx, "assign tasks"); err != nil {
		return nil, err
	}
	// The person must be active, and a developer of the project.
	_, project, can, err := t.findTask(ctx, request.GetTask())
	if err != nil {
		return nil, err
	}
	if !can.manage {
		return nil, status.Error(codes.PermissionDenied, "only mentors of this project can assign tasks")
	}
	developer, err := t.activeMember(ctx, request.GetAssigneeId())
	if err != nil {
		return nil, err
	}
	roles, err := t.store.Roles(ctx, project.Key, developer.ID)
	if err != nil {
		return nil, databaseError(err)
	}
	if !slices.Contains(roles, "developer") {
		return nil, status.Errorf(codes.FailedPrecondition,
			"%s is not a developer of %s", developer.Name, project.Key)
	}

	task, err := t.changeTask(ctx, request.GetTask(), request.ExpectedVersion,
		func(task *store.Task, _ access, _ uuid.UUID) ([]store.Change, error) {
			if task.State == "done" || task.State == "cancelled" {
				return nil, status.Errorf(codes.FailedPrecondition, "the task is already %s", task.State)
			}
			data := map[string]string{"to_id": developer.ID.String()}
			note := strings.TrimSpace(request.GetNote())
			if note != "" {
				data["note"] = note
			}
			if task.Assignee != nil {
				if task.Assignee.ID == developer.ID {
					return nil, status.Errorf(codes.FailedPrecondition,
						"the task is already assigned to %s", developer.Name)
				}
				data["from_id"] = task.Assignee.ID.String()
			}
			task.Assignee = &store.Person{ID: developer.ID}
			return []store.Change{{Type: "handoff", Data: data, Notify: []store.Notice{
				{MemberID: developer.ID, Type: "handoff", Text: note},
			}}}, nil
		})
	if err != nil {
		return nil, err
	}
	return &trackerv1.HandoffTaskResponse{Task: taskToProto(task)}, nil
}

func (t *Tracker) ApproveTask(
	ctx context.Context, request *trackerv1.ApproveTaskRequest,
) (*trackerv1.ApproveTaskResponse, error) {
	if err := person(ctx, "approve tasks"); err != nil {
		return nil, err
	}
	task, err := t.changeTask(ctx, request.GetTask(), request.ExpectedVersion,
		func(task *store.Task, can access, _ uuid.UUID) ([]store.Change, error) {
			if !can.manage {
				return nil, status.Error(codes.PermissionDenied,
					"only mentors of this project can approve tasks")
			}
			if task.State != "in_review" {
				return nil, status.Error(codes.FailedPrecondition, "only a task in review can be approved")
			}
			task.State = "done"
			return []store.Change{decision("approved", "done", request.GetNote(), task)}, nil
		})
	if err != nil {
		return nil, err
	}
	return &trackerv1.ApproveTaskResponse{Task: taskToProto(task)}, nil
}

func (t *Tracker) RequestChanges(
	ctx context.Context, request *trackerv1.RequestChangesRequest,
) (*trackerv1.RequestChangesResponse, error) {
	if err := person(ctx, "decide about tasks"); err != nil {
		return nil, err
	}
	if strings.TrimSpace(request.GetNote()) == "" {
		return nil, status.Error(codes.InvalidArgument, "say what should change")
	}
	task, err := t.changeTask(ctx, request.GetTask(), request.ExpectedVersion,
		func(task *store.Task, can access, _ uuid.UUID) ([]store.Change, error) {
			if !can.manage {
				return nil, status.Error(codes.PermissionDenied,
					"only mentors of this project can request changes")
			}
			if task.State != "in_review" {
				return nil, status.Error(codes.FailedPrecondition, "the task is not in review")
			}
			task.State = "in_progress"
			return []store.Change{decision("changes_requested", "in_progress", request.GetNote(), task)}, nil
		})
	if err != nil {
		return nil, err
	}
	return &trackerv1.RequestChangesResponse{Task: taskToProto(task)}, nil
}

// decision describes what a mentor decided about a review, and tells the developer.
func decision(kind, newState, note string, task *store.Task) store.Change {
	change := fromTo(kind, "in_review", newState)
	note = strings.TrimSpace(note)
	if note != "" {
		change.Data["note"] = note
	}
	if task.Assignee != nil {
		change.Notify = []store.Notice{{MemberID: task.Assignee.ID, Type: kind, Text: note}}
	}
	return change
}

func (t *Tracker) AddComment(
	ctx context.Context, request *trackerv1.AddCommentRequest,
) (*trackerv1.AddCommentResponse, error) {
	_, callerID, err := callerOf(ctx)
	if err != nil {
		return nil, err
	}
	task, project, access, err := t.findTask(ctx, request.GetTask())
	if err != nil {
		return nil, err
	}
	if err := notArchived(project); err != nil {
		return nil, err
	}
	body := strings.TrimSpace(request.GetBody())
	if body == "" {
		return nil, status.Error(codes.InvalidArgument, "the comment is empty")
	}
	visibility := "public"
	switch request.GetVisibility() {
	case trackerv1.CommentVisibility_COMMENT_VISIBILITY_UNSPECIFIED,
		trackerv1.CommentVisibility_COMMENT_VISIBILITY_PUBLIC:
	case trackerv1.CommentVisibility_COMMENT_VISIBILITY_INTERNAL:
		if !access.manage && !access.advise {
			return nil, status.Error(codes.PermissionDenied, "only mentors can write internal comments")
		}
		visibility = "internal"
	default:
		return nil, status.Error(codes.InvalidArgument, "unknown visibility")
	}

	var mentioned []uuid.UUID
	for _, text := range request.GetMentionedMemberIds() {
		id, err := uuid.Parse(text)
		if err != nil {
			return nil, status.Error(codes.InvalidArgument, "mentioned member IDs must be UUIDs")
		}
		if slices.Contains(mentioned, id) {
			continue
		}
		roles, err := t.store.Roles(ctx, project.Key, id)
		if err != nil {
			return nil, databaseError(err)
		}
		canSee := len(roles) > 0 && (visibility == "public" || slices.Contains(roles, "mentor"))
		if !canSee {
			return nil, status.Error(codes.InvalidArgument, "a mentioned member cannot see this comment")
		}
		mentioned = append(mentioned, id)
	}

	// Mentioned people should know, and so should the people who work on the
	// task. Internal comments are only for mentors.
	var notices []store.Notice
	for _, id := range mentioned {
		notices = append(notices, store.Notice{MemberID: id, Type: "mention", Text: body})
	}
	if visibility == "public" {
		for _, person := range []*store.Person{task.Assignee, task.Reviewer} {
			if person == nil || slices.Contains(mentioned, person.ID) {
				continue
			}
			notice := store.Notice{MemberID: person.ID, Type: "comment", Text: body}
			if !slices.Contains(notices, notice) {
				notices = append(notices, notice)
			}
		}
	}

	t.rememberCaller(ctx, callerID)
	comment, err := t.store.AddComment(ctx, task.ID, callerID, body, visibility, mentioned, notices)
	if err != nil {
		return nil, databaseError(err)
	}
	return &trackerv1.AddCommentResponse{Comment: commentToProto(comment)}, nil
}

// ---- Shared by the methods above ----

// findTask finds a task by key or ID, if the caller may see it.
func (t *Tracker) findTask(ctx context.Context, name string) (store.Task, store.Project, access, error) {
	fail := func(err error) (store.Task, store.Project, access, error) {
		return store.Task{}, store.Project{}, access{}, err
	}
	notFound := status.Errorf(codes.NotFound, "no task %q", name)

	var task store.Task
	var err error
	if id, parseErr := uuid.Parse(name); parseErr == nil {
		task, err = t.store.TaskByID(ctx, id)
	} else {
		projectKey, number, ok := parseTaskKey(name)
		if !ok {
			return fail(status.Error(codes.InvalidArgument, "task must be a key such as CHK-142, or an ID"))
		}
		task, err = t.store.TaskByKey(ctx, projectKey, number)
	}
	if errors.Is(err, store.ErrNotFound) {
		return fail(notFound)
	}
	if err != nil {
		return fail(databaseError(err))
	}

	project, access, err := t.projectAccess(ctx, task.ProjectKey)
	if status.Code(err) == codes.NotFound {
		return fail(notFound) // same answer as for a task that does not exist
	}
	if err != nil {
		return fail(err)
	}
	return task, project, access, nil
}

// changeTask does what every change needs: find the task, check the project
// and the version, then let decide make the change while the task is locked.
func (t *Tracker) changeTask(
	ctx context.Context, name string, expectedVersion *uint32,
	decide func(*store.Task, access, uuid.UUID) ([]store.Change, error),
) (store.Task, error) {
	_, callerID, err := callerOf(ctx)
	if err != nil {
		return store.Task{}, err
	}
	found, project, access, err := t.findTask(ctx, name)
	if err != nil {
		return store.Task{}, err
	}
	if err := notArchived(project); err != nil {
		return store.Task{}, err
	}

	t.rememberCaller(ctx, callerID)
	task, err := t.store.ChangeTask(ctx, found.ID, callerID, func(task *store.Task) ([]store.Change, error) {
		if expectedVersion != nil && uint32(task.Version) != *expectedVersion {
			return nil, status.Errorf(codes.Aborted,
				"someone changed the task: it is at version %d, not %d", task.Version, *expectedVersion)
		}
		return decide(task, access, callerID)
	})
	if _, isStatus := status.FromError(err); err != nil && isStatus {
		return task, err // one of our own refusals
	}
	if err != nil {
		return task, databaseError(err)
	}
	return task, nil
}

// rememberCaller caches the caller, so that their name can be shown. The work
// continues without it: Identity may be down.
func (t *Tracker) rememberCaller(ctx context.Context, id uuid.UUID) {
	if _, err := t.member(ctx, id); err != nil {
		slog.Warn("caller is not in the member cache", "member_id", id, "error", err)
	}
}

func fromTo(changeType, from, to string) store.Change {
	return store.Change{Type: changeType, Data: map[string]string{"from": from, "to": to}}
}

// parseTaskKey splits "CHK-142" into "CHK" and 142.
func parseTaskKey(key string) (string, int32, bool) {
	project, number, ok := strings.Cut(normalizeKey(key), "-")
	if !ok || !projectKeyPattern.MatchString(project) {
		return "", 0, false
	}
	n, err := strconv.ParseInt(number, 10, 32)
	if err != nil || n < 1 {
		return "", 0, false
	}
	return project, int32(n), true
}

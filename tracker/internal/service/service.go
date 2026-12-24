// Package service is the gRPC side of Tracker: one method per rpc in
// tracker_service.proto. It checks permissions, then asks the store.
package service

import (
	"context"
	"errors"
	"log/slog"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	identityv1 "forge/tracker/gen/forge/identity/v1"
	trackerv1 "forge/tracker/gen/forge/tracker/v1"
	"forge/tracker/internal/auth"
	"forge/tracker/internal/store"
)

const (
	defaultPageSize = 50
	maxPageSize     = 100
)

var projectKeyPattern = regexp.MustCompile(`^[A-Z][A-Z0-9]{1,9}$`)

// Tracker answers the rpcs.
type Tracker struct {
	trackerv1.UnimplementedTrackerServiceServer
	store    *store.Store
	identity identityv1.IdentityServiceClient
}

// New makes a Tracker.
func New(s *store.Store, identity identityv1.IdentityServiceClient) *Tracker {
	return &Tracker{store: s, identity: identity}
}

// ---- Projects ----

func (t *Tracker) CreateProject(
	ctx context.Context, request *trackerv1.CreateProjectRequest,
) (*trackerv1.CreateProjectResponse, error) {
	if _, err := admin(ctx); err != nil {
		return nil, err
	}
	key := normalizeKey(request.GetKey())
	if !projectKeyPattern.MatchString(key) {
		return nil, status.Error(codes.InvalidArgument, "key must be 2 to 10 letters or digits, e.g. CHK")
	}
	name := strings.TrimSpace(request.GetName())
	if name == "" {
		return nil, status.Error(codes.InvalidArgument, "name is required")
	}
	lead, err := t.activeMember(ctx, request.GetLeadId())
	if err != nil {
		return nil, err
	}

	project, err := t.store.CreateProject(ctx, store.Project{
		Key:         key,
		Name:        name,
		Description: request.GetDescription(),
		GithubRepo:  request.GithubRepo,
		Lead:        store.Person{ID: lead.ID},
	})
	if errors.Is(err, store.ErrKeyTaken) {
		return nil, status.Errorf(codes.AlreadyExists, "project %s already exists", key)
	}
	if err != nil {
		return nil, databaseError(err)
	}
	return &trackerv1.CreateProjectResponse{Project: projectToProto(project)}, nil
}

func (t *Tracker) ListProjects(
	ctx context.Context, _ *trackerv1.ListProjectsRequest,
) (*trackerv1.ListProjectsResponse, error) {
	caller, id, err := callerOf(ctx)
	if err != nil {
		return nil, err
	}
	var projects []store.Project
	if caller.IsAdmin {
		projects, err = t.store.Projects(ctx)
	} else {
		projects, err = t.store.ProjectsOf(ctx, id)
	}
	if err != nil {
		return nil, databaseError(err)
	}
	response := &trackerv1.ListProjectsResponse{}
	for _, project := range projects {
		response.Projects = append(response.Projects, projectToProto(project))
	}
	return response, nil
}

func (t *Tracker) AddProjectMember(
	ctx context.Context, request *trackerv1.AddProjectMemberRequest,
) (*trackerv1.AddProjectMemberResponse, error) {
	if _, err := admin(ctx); err != nil {
		return nil, err
	}
	role, ok := roleNames[request.GetRole()]
	if !ok {
		return nil, status.Error(codes.InvalidArgument, "role must be mentor or developer")
	}
	project, _, err := t.projectAccess(ctx, request.GetProjectKey())
	if err != nil {
		return nil, err
	}
	member, err := t.activeMember(ctx, request.GetMemberId())
	if err != nil {
		return nil, err
	}
	if err := t.store.AddProjectMember(ctx, project.ID, member.ID, role); err != nil {
		return nil, databaseError(err)
	}
	person := store.Person{ID: member.ID, Name: member.Name, AvatarURL: member.AvatarURL}
	return &trackerv1.AddProjectMemberResponse{Member: personToProto(person)}, nil
}

// ---- Tasks ----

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
	if !access.canManage {
		return nil, status.Error(codes.PermissionDenied, "only mentors of this project can create tasks")
	}
	if project.Status != "active" {
		return nil, status.Error(codes.FailedPrecondition, "project is archived")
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

	// Only for showing the creator's name, so the task is still created if
	// Identity is down.
	if _, err := t.member(ctx, callerID); err != nil {
		slog.Warn("creator is not in the member cache", "member_id", callerID, "error", err)
	}

	task, err := t.store.CreateTask(ctx, project.ID, store.Task{
		Title:              title,
		Description:        request.GetDescription(),
		AcceptanceCriteria: request.GetAcceptanceCriteria(),
		Priority:           priorityName,
		Type:               typeName,
		CreatedBy:          store.Person{ID: callerID},
	})
	if err != nil {
		return nil, databaseError(err)
	}
	return &trackerv1.CreateTaskResponse{Task: taskToProto(task)}, nil
}

func (t *Tracker) GetTask(
	ctx context.Context, request *trackerv1.GetTaskRequest,
) (*trackerv1.GetTaskResponse, error) {
	notFound := status.Errorf(codes.NotFound, "no task %q", request.GetTask())

	var task store.Task
	var err error
	if id, parseErr := uuid.Parse(request.GetTask()); parseErr == nil {
		task, err = t.store.TaskByID(ctx, id)
	} else {
		projectKey, number, ok := parseTaskKey(request.GetTask())
		if !ok {
			return nil, status.Error(codes.InvalidArgument, "task must be a key such as CHK-142, or an ID")
		}
		task, err = t.store.TaskByKey(ctx, projectKey, number)
	}
	if errors.Is(err, store.ErrNotFound) {
		return nil, notFound
	}
	if err != nil {
		return nil, databaseError(err)
	}

	_, _, err = t.projectAccess(ctx, task.ProjectKey)
	if status.Code(err) == codes.NotFound {
		return nil, notFound // same answer as for a task that does not exist
	}
	if err != nil {
		return nil, err
	}
	return &trackerv1.GetTaskResponse{Task: taskToProto(task)}, nil
}

func (t *Tracker) ListTasks(
	ctx context.Context, request *trackerv1.ListTasksRequest,
) (*trackerv1.ListTasksResponse, error) {
	project, _, err := t.projectAccess(ctx, request.GetProjectKey())
	if err != nil {
		return nil, err
	}
	state := "" // every state
	if request.GetState() != trackerv1.TaskState_TASK_STATE_UNSPECIFIED {
		var ok bool
		if state, ok = stateNames[request.GetState()]; !ok {
			return nil, status.Error(codes.InvalidArgument, "unknown state")
		}
	}
	after := int64(0)
	if token := request.GetPageToken(); token != "" {
		after, err = strconv.ParseInt(token, 10, 32)
		if err != nil {
			return nil, status.Error(codes.InvalidArgument, "bad page_token")
		}
	}
	pageSize := defaultPageSize
	if request.GetPageSize() > 0 {
		pageSize = int(min(request.GetPageSize(), maxPageSize))
	}

	// Ask for one more than needed, to know whether there is another page.
	tasks, err := t.store.Tasks(ctx, project.ID, state, int32(after), pageSize+1)
	if err != nil {
		return nil, databaseError(err)
	}
	response := &trackerv1.ListTasksResponse{}
	if len(tasks) > pageSize {
		tasks = tasks[:pageSize]
		response.NextPageToken = strconv.Itoa(int(tasks[pageSize-1].Number))
	}
	for _, task := range tasks {
		response.Tasks = append(response.Tasks, taskToProto(task))
	}
	return response, nil
}

// ---- Permissions ----

type access struct {
	canManage bool // mentor of the project, or admin
}

// callerOf returns who is calling. The interceptor has already checked the token.
func callerOf(ctx context.Context) (auth.Caller, uuid.UUID, error) {
	caller, ok := auth.FromContext(ctx)
	if !ok {
		return caller, uuid.Nil, status.Error(codes.Unauthenticated, "no access token")
	}
	id, err := uuid.Parse(caller.MemberID)
	if err != nil {
		return caller, uuid.Nil, status.Error(codes.Unauthenticated, "invalid access token")
	}
	return caller, id, nil
}

func admin(ctx context.Context) (uuid.UUID, error) {
	caller, id, err := callerOf(ctx)
	if err != nil {
		return id, err
	}
	if !caller.IsAdmin {
		return id, status.Error(codes.PermissionDenied, "only admins can do this")
	}
	return id, nil
}

// projectAccess finds a project and what the caller may do in it. To someone
// with no role, the project looks as if it does not exist.
func (t *Tracker) projectAccess(ctx context.Context, key string) (store.Project, access, error) {
	key = normalizeKey(key)
	notFound := status.Errorf(codes.NotFound, "no project %q", key)

	caller, id, err := callerOf(ctx)
	if err != nil {
		return store.Project{}, access{}, err
	}
	project, err := t.store.Project(ctx, key)
	if errors.Is(err, store.ErrNotFound) {
		return project, access{}, notFound
	}
	if err != nil {
		return project, access{}, databaseError(err)
	}
	if caller.IsAdmin {
		return project, access{canManage: true}, nil
	}
	roles, err := t.store.Roles(ctx, key, id)
	if err != nil {
		return project, access{}, databaseError(err)
	}
	if len(roles) == 0 {
		return store.Project{}, access{}, notFound
	}
	return project, access{canManage: slices.Contains(roles, "mentor")}, nil
}

// ---- Members ----

// activeMember checks an ID that a request wants to put on a project.
func (t *Tracker) activeMember(ctx context.Context, memberID string) (store.Member, error) {
	id, err := uuid.Parse(memberID)
	if err != nil {
		return store.Member{}, status.Error(codes.InvalidArgument, "member ID must be a UUID")
	}
	member, err := t.member(ctx, id)
	if err != nil {
		return member, err
	}
	if member.Status != "active" {
		return member, status.Errorf(codes.FailedPrecondition, "%s is not an active member", member.Name)
	}
	return member, nil
}

// member looks in the cache first, and asks Identity only about new members.
func (t *Tracker) member(ctx context.Context, id uuid.UUID) (store.Member, error) {
	member, err := t.store.Member(ctx, id)
	if err == nil {
		return member, nil
	}
	if !errors.Is(err, store.ErrNotFound) {
		return member, databaseError(err)
	}

	response, err := t.identity.GetMember(ctx, &identityv1.GetMemberRequest{MemberId: id.String()})
	if status.Code(err) == codes.NotFound {
		return member, status.Errorf(codes.NotFound, "no member with id %s", id)
	}
	if err != nil {
		slog.Error("Identity did not answer", "error", err)
		return member, status.Error(codes.Unavailable, "Identity is not available")
	}
	found := response.GetMember()
	member = store.Member{
		ID:        id,
		Kind:      memberKindNames[found.GetKind()],
		Name:      found.GetDisplayName(),
		AvatarURL: found.AvatarUrl,
		Status:    memberStatusNames[found.GetStatus()],
		Version:   int64(found.GetVersion()),
	}
	if err := t.store.SaveMember(ctx, member); err != nil {
		return member, databaseError(err)
	}
	return member, nil
}

// ---- Small helpers ----

func normalizeKey(key string) string {
	return strings.ToUpper(strings.TrimSpace(key))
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

// databaseError logs the real error, but tells the caller only that it failed.
func databaseError(err error) error {
	slog.Error("database error", "error", err)
	return status.Error(codes.Internal, "database error")
}

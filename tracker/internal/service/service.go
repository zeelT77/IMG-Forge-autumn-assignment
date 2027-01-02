// Package service is the gRPC side of Tracker: one method per rpc in
// tracker_service.proto. It checks permissions, then asks the store.
//
// This file has projects, members and permissions. tasks.go has everything
// about tasks, planning.go has labels, milestones, checklists and dependencies,
// progress.go has notifications and progress, github.go listens to GitHub, and
// agents.go keeps the log of our AI agents.
package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	identityv1 "forge/tracker/gen/forge/identity/v1"
	trackerv1 "forge/tracker/gen/forge/tracker/v1"
	"forge/tracker/internal/auth"
	"forge/tracker/internal/store"
)

var (
	projectKeyPattern = regexp.MustCompile(`^[A-Z][A-Z0-9]{1,9}$`)
	githubRepoPattern = regexp.MustCompile(`^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$`)
)

// Tracker answers the rpcs.
type Tracker struct {
	trackerv1.UnimplementedTrackerServiceServer
	store    *store.Store
	identity identityv1.IdentityServiceClient
	zone     *time.Location // decides when a day or a week starts

	// GithubSecret is what GitHub signs its messages with. Empty: not set up yet.
	GithubSecret string
}

// New makes a Tracker.
func New(s *store.Store, identity identityv1.IdentityServiceClient, zone *time.Location) *Tracker {
	return &Tracker{store: s, identity: identity, zone: zone}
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
	repo, err := githubRepo(request.GetGithubRepo())
	if err != nil {
		return nil, err
	}
	lead, err := t.activeMember(ctx, request.GetLeadId())
	if err != nil {
		return nil, err
	}

	project, err := t.store.CreateProject(ctx, store.Project{
		Key:         key,
		Name:        name,
		Description: request.GetDescription(),
		GithubRepo:  repo,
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
	if caller.IsAdmin || caller.IsAgent() {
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

func (t *Tracker) GetProject(
	ctx context.Context, request *trackerv1.GetProjectRequest,
) (*trackerv1.GetProjectResponse, error) {
	project, _, err := t.projectAccess(ctx, request.GetProjectKey())
	if err != nil {
		return nil, err
	}
	labels, err := t.store.Labels(ctx, project.ID)
	if err != nil {
		return nil, databaseError(err)
	}
	milestones, err := t.store.Milestones(ctx, project.ID)
	if err != nil {
		return nil, databaseError(err)
	}
	response := &trackerv1.GetProjectResponse{Project: projectToProto(project)}
	for _, label := range labels {
		response.Labels = append(response.Labels, labelToProto(label))
	}
	for _, milestone := range milestones {
		response.Milestones = append(response.Milestones, milestoneToProto(milestone))
	}
	return response, nil
}

func (t *Tracker) UpdateProject(
	ctx context.Context, request *trackerv1.UpdateProjectRequest,
) (*trackerv1.UpdateProjectResponse, error) {
	if _, err := admin(ctx); err != nil {
		return nil, err
	}
	project, _, err := t.projectAccess(ctx, request.GetProjectKey())
	if err != nil {
		return nil, err
	}
	if request.Name != nil {
		if project.Name = strings.TrimSpace(request.GetName()); project.Name == "" {
			return nil, status.Error(codes.InvalidArgument, "name cannot be empty")
		}
	}
	if request.Description != nil {
		project.Description = request.GetDescription()
	}
	if request.GithubRepo != nil {
		if project.GithubRepo, err = githubRepo(request.GetGithubRepo()); err != nil {
			return nil, err
		}
	}
	if request.LeadId != nil {
		lead, err := t.activeMember(ctx, request.GetLeadId())
		if err != nil {
			return nil, err
		}
		project.Lead = store.Person{ID: lead.ID}
	}
	if request.Status != nil {
		var ok bool
		if project.Status, ok = projectStatusNames[request.GetStatus()]; !ok {
			return nil, status.Error(codes.InvalidArgument, "status must be active or archived")
		}
	}
	project, err = t.store.UpdateProject(ctx, project)
	if err != nil {
		return nil, databaseError(err)
	}
	return &trackerv1.UpdateProjectResponse{Project: projectToProto(project)}, nil
}

// githubRepo checks "owner/repo". Empty means that there is none.
func githubRepo(text string) (*string, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return nil, nil
	}
	if !githubRepoPattern.MatchString(text) {
		return nil, status.Error(codes.InvalidArgument, "write the GitHub repository as owner/repo")
	}
	return &text, nil
}

func (t *Tracker) RemoveProjectMember(
	ctx context.Context, request *trackerv1.RemoveProjectMemberRequest,
) (*trackerv1.RemoveProjectMemberResponse, error) {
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
	memberID, err := parseID(request.GetMemberId(), "member ID")
	if err != nil {
		return nil, err
	}
	if role == "mentor" && memberID == project.Lead.ID {
		return nil, status.Error(codes.FailedPrecondition, "the lead is always a mentor. Choose another lead first")
	}
	err = t.store.RemoveProjectMember(ctx, project.ID, memberID, role)
	if errors.Is(err, store.ErrNotFound) {
		return nil, status.Errorf(codes.NotFound, "they are not a %s of %s", role, project.Key)
	}
	if err != nil {
		return nil, databaseError(err)
	}
	return &trackerv1.RemoveProjectMemberResponse{}, nil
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

func (t *Tracker) ListProjectMembers(
	ctx context.Context, request *trackerv1.ListProjectMembersRequest,
) (*trackerv1.ListProjectMembersResponse, error) {
	project, _, err := t.projectAccess(ctx, request.GetProjectKey())
	if err != nil {
		return nil, err
	}
	members, err := t.store.ProjectMembers(ctx, project.ID)
	if err != nil {
		return nil, databaseError(err)
	}
	response := &trackerv1.ListProjectMembersResponse{}
	for _, member := range members {
		result := &trackerv1.ProjectMember{Person: personToProto(member.Person)}
		for _, role := range member.Roles {
			result.Roles = append(result.Roles, enumOf(roleNames, role))
		}
		response.Members = append(response.Members, result)
	}
	return response, nil
}

func (t *Tracker) GetPerson(
	ctx context.Context, request *trackerv1.GetPersonRequest,
) (*trackerv1.GetPersonResponse, error) {
	caller, callerID, err := callerOf(ctx)
	if err != nil {
		return nil, err
	}
	id, err := parseID(request.GetMemberId(), "member ID")
	if err != nil {
		return nil, err
	}
	member, err := t.member(ctx, id)
	if err != nil {
		return nil, err
	}
	projects, err := t.store.SharedProjects(ctx, id, callerID, caller.IsAdmin)
	if err != nil {
		return nil, databaseError(err)
	}
	response := &trackerv1.GetPersonResponse{Person: personToProto(store.Person{
		ID: member.ID, Name: member.Name, AvatarURL: member.AvatarURL, HasLeft: member.Status != "active",
	})}
	for _, project := range projects {
		result := &trackerv1.PersonProject{ProjectKey: project.Key, ProjectName: project.Name}
		for _, role := range project.Roles {
			result.Roles = append(result.Roles, enumOf(roleNames, role))
		}
		response.Projects = append(response.Projects, result)
	}
	return response, nil
}

// ---- Permissions ----

type access struct {
	manage bool // mentor of the project, or admin
	advise bool // an AI agent: sees what mentors see, but changes nothing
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

// person refuses bots. Agents may suggest, but people decide.
func person(ctx context.Context, action string) error {
	caller, _, err := callerOf(ctx)
	if err != nil {
		return err
	}
	if caller.IsBot {
		return status.Errorf(codes.PermissionDenied, "only a person can %s", action)
	}
	return nil
}

func notArchived(project store.Project) error {
	if project.Status != "active" {
		return status.Error(codes.FailedPrecondition, "project is archived")
	}
	return nil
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
		return project, access{manage: true}, nil
	}
	if caller.IsAgent() {
		return project, access{advise: true}, nil
	}
	roles, err := t.store.Roles(ctx, key, id)
	if err != nil {
		return project, access{}, databaseError(err)
	}
	if len(roles) == 0 {
		return store.Project{}, access{}, notFound
	}
	return project, access{manage: slices.Contains(roles, "mentor")}, nil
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
	member, err = memberFromIdentity(response.GetMember())
	if err != nil {
		return member, status.Error(codes.Internal, "Identity sent a strange member")
	}
	if err := t.store.SaveMember(ctx, member); err != nil {
		return member, databaseError(err)
	}
	return member, nil
}

// SaveMember updates the cache when an event says that a member changed.
func (t *Tracker) SaveMember(ctx context.Context, changed *identityv1.Member) error {
	member, err := memberFromIdentity(changed)
	if err != nil {
		slog.Error("ignored a member that we do not understand", "error", err)
		return nil
	}
	return t.store.SaveMember(ctx, member)
}

func memberFromIdentity(m *identityv1.Member) (store.Member, error) {
	id, err := uuid.Parse(m.GetMemberId())
	if err != nil {
		return store.Member{}, err
	}
	kind, knownKind := memberKindNames[m.GetKind()]
	memberStatus, knownStatus := memberStatusNames[m.GetStatus()]
	if !knownKind || !knownStatus {
		return store.Member{}, fmt.Errorf("unknown kind %v or status %v", m.GetKind(), m.GetStatus())
	}
	return store.Member{
		ID: id, Kind: kind, Name: m.GetDisplayName(), AvatarURL: m.AvatarUrl,
		Status: memberStatus, Version: int64(m.GetVersion()),
	}, nil
}

// ---- Small helpers ----

func parseID(text, name string) (uuid.UUID, error) {
	id, err := uuid.Parse(text)
	if err != nil {
		return id, status.Errorf(codes.InvalidArgument, "%s must be a UUID", name)
	}
	return id, nil
}

func normalizeKey(key string) string {
	return strings.ToUpper(strings.TrimSpace(key))
}

// databaseError logs the real error, but tells the caller only that it failed.
func databaseError(err error) error {
	slog.Error("database error", "error", err)
	return status.Error(codes.Internal, "database error")
}

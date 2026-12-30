package service

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	identityv1 "forge/tracker/gen/forge/identity/v1"
	trackerv1 "forge/tracker/gen/forge/tracker/v1"
	"forge/tracker/internal/auth"
	"forge/tracker/internal/store"
)

// These tests use the real Postgres (docker compose up -d postgres rabbitmq first). Each test
// gets its own empty schema, so your data is never touched.

const (
	asha     = "00000000-0000-4000-8000-000000000001" // admin
	ravi     = "00000000-0000-4000-8000-000000000002" // mentor
	meera    = "00000000-0000-4000-8000-000000000003" // developer
	oldTimer = "00000000-0000-4000-8000-000000000004" // graduated
	nobody   = "00000000-0000-4000-8000-0000000000ff"
)

// fakeIdentity knows the sample members, and can be switched off.
type fakeIdentity struct {
	identityv1.IdentityServiceClient
	down bool
}

func (f *fakeIdentity) GetMember(
	_ context.Context, request *identityv1.GetMemberRequest, _ ...grpc.CallOption,
) (*identityv1.GetMemberResponse, error) {
	if f.down {
		return nil, status.Error(codes.Unavailable, "connection refused")
	}
	names := map[string]string{asha: "Asha", ravi: "Ravi", meera: "Meera", oldTimer: "Omar"}
	name, ok := names[request.GetMemberId()]
	if !ok {
		return nil, status.Error(codes.NotFound, "no member")
	}
	memberStatus := identityv1.MemberStatus_MEMBER_STATUS_ACTIVE
	if name == "Omar" {
		memberStatus = identityv1.MemberStatus_MEMBER_STATUS_GRADUATED
	}
	return &identityv1.GetMemberResponse{Member: &identityv1.Member{
		MemberId: request.GetMemberId(), DisplayName: name, Status: memberStatus,
		Version: 1, Kind: identityv1.MemberKind_MEMBER_KIND_HUMAN,
	}}, nil
}

// bot has every permission of an admin, except being a person.
func bot() context.Context {
	return auth.WithCaller(context.Background(), auth.Caller{MemberID: asha, IsAdmin: true, IsBot: true})
}

func as(memberID string) context.Context {
	return auth.WithCaller(context.Background(), auth.Caller{MemberID: memberID, IsAdmin: memberID == asha})
}

func setup(t *testing.T) (*Tracker, *fakeIdentity) {
	t.Helper()
	ctx := context.Background()
	config, err := store.Config()
	if err != nil {
		t.Fatal(err)
	}
	conn, err := pgx.ConnectConfig(ctx, config.ConnConfig.Copy())
	if err != nil {
		t.Fatal(err)
	}
	schema := "test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if _, err := conn.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	config.ConnConfig.RuntimeParams["search_path"] = schema
	db, err := store.Open(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		db.Close()
		if _, err := conn.Exec(ctx, "DROP SCHEMA "+schema+" CASCADE"); err != nil {
			t.Error(err)
		}
		_ = conn.Close(ctx)
	})
	identity := &fakeIdentity{}
	return New(db, identity, time.UTC), identity
}

// setupProject also makes project CHK: Ravi is its mentor, Meera a developer.
func setupProject(t *testing.T) (*Tracker, *fakeIdentity) {
	t.Helper()
	tracker, identity := setup(t)
	_, err := tracker.CreateProject(as(asha), &trackerv1.CreateProjectRequest{Key: "chk", Name: "Chakra", LeadId: ravi})
	if err != nil {
		t.Fatal(err)
	}
	_, err = tracker.AddProjectMember(as(asha), &trackerv1.AddProjectMemberRequest{
		ProjectKey: "CHK", MemberId: meera, Role: trackerv1.ProjectRole_PROJECT_ROLE_DEVELOPER,
	})
	if err != nil {
		t.Fatal(err)
	}
	return tracker, identity
}

func createTask(t *testing.T, tracker *Tracker, title string) *trackerv1.Task {
	t.Helper()
	response, err := tracker.CreateTask(as(ravi), &trackerv1.CreateTaskRequest{ProjectKey: "CHK", Title: title})
	if err != nil {
		t.Fatal(err)
	}
	return response.GetTask()
}

func wantCode(t *testing.T, err error, want codes.Code) {
	t.Helper()
	if got := status.Code(err); got != want {
		t.Errorf("got %v (%v), want %v", got, err, want)
	}
}

func TestCreateProject(t *testing.T) {
	tracker, _ := setup(t)
	request := func(key, name, lead string) *trackerv1.CreateProjectRequest {
		return &trackerv1.CreateProjectRequest{Key: key, Name: name, LeadId: lead}
	}

	response, err := tracker.CreateProject(as(asha), request("chk", "Chakra", ravi))
	if err != nil {
		t.Fatal(err)
	}
	project := response.GetProject()
	if project.GetKey() != "CHK" || project.GetLead().GetName() != "Ravi" ||
		project.GetStatus() != trackerv1.ProjectStatus_PROJECT_STATUS_ACTIVE {
		t.Errorf("got %v", project)
	}

	for _, test := range []struct {
		caller  string
		request *trackerv1.CreateProjectRequest
		want    codes.Code
	}{
		{ravi, request("NB", "Noticeboard", ravi), codes.PermissionDenied},
		{asha, request("CHK", "Again", ravi), codes.AlreadyExists},
		{asha, request("N-B", "Noticeboard", ravi), codes.InvalidArgument},
		{asha, request("NB", " ", ravi), codes.InvalidArgument},
		{asha, request("NB", "Noticeboard", "ravi"), codes.InvalidArgument},
		{asha, request("NB", "Noticeboard", nobody), codes.NotFound},
		{asha, request("NB", "Noticeboard", oldTimer), codes.FailedPrecondition},
	} {
		_, err := tracker.CreateProject(as(test.caller), test.request)
		wantCode(t, err, test.want)
	}
}

func TestPeopleSeeOnlyTheirProjects(t *testing.T) {
	tracker, _ := setupProject(t)
	_, err := tracker.CreateProject(as(asha), &trackerv1.CreateProjectRequest{Key: "NB", Name: "Noticeboard", LeadId: ravi})
	if err != nil {
		t.Fatal(err)
	}
	task := createTask(t, tracker, "Secret")

	for caller, want := range map[string][]string{
		asha: {"CHK", "NB"}, ravi: {"CHK", "NB"}, meera: {"CHK"}, nobody: nil,
	} {
		response, err := tracker.ListProjects(as(caller), &trackerv1.ListProjectsRequest{})
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, project := range response.GetProjects() {
			got = append(got, project.GetKey())
		}
		if !slices.Equal(got, want) {
			t.Errorf("%s sees %v, want %v", caller, got, want)
		}
	}

	_, err = tracker.ListTasks(as(nobody), &trackerv1.ListTasksRequest{ProjectKey: "CHK"})
	wantCode(t, err, codes.NotFound)
	for _, name := range []string{task.GetKey(), task.GetTaskId()} {
		_, err = tracker.GetTask(as(nobody), &trackerv1.GetTaskRequest{Task: name})
		wantCode(t, err, codes.NotFound)
	}
}

func TestCreateAndGetTask(t *testing.T) {
	tracker, _ := setupProject(t)
	response, err := tracker.CreateTask(as(ravi), &trackerv1.CreateTaskRequest{
		ProjectKey: "chk", Title: " Dark mode ", AcceptanceCriteria: "- A switch",
		Type: trackerv1.TaskType_TASK_TYPE_BUG,
	})
	if err != nil {
		t.Fatal(err)
	}
	task := response.GetTask()
	if task.GetKey() != "CHK-1" || task.GetTitle() != "Dark mode" || task.GetVersion() != 1 ||
		task.GetState() != trackerv1.TaskState_TASK_STATE_BACKLOG ||
		task.GetPriority() != trackerv1.TaskPriority_TASK_PRIORITY_MEDIUM ||
		task.GetType() != trackerv1.TaskType_TASK_TYPE_BUG ||
		task.GetCreatedBy().GetName() != "Ravi" || task.GetAssignee() != nil {
		t.Errorf("got %v", task)
	}

	for _, name := range []string{"CHK-1", "chk-1", task.GetTaskId()} {
		got, err := tracker.GetTask(as(meera), &trackerv1.GetTaskRequest{Task: name})
		if err != nil || got.GetTask().GetTaskId() != task.GetTaskId() {
			t.Errorf("%s: got %v, %v", name, got, err)
		}
	}
	for name, want := range map[string]codes.Code{
		"CHK-2": codes.NotFound, "NB-1": codes.NotFound, nobody: codes.NotFound,
		"": codes.InvalidArgument, "CHK": codes.InvalidArgument, "CHK-x": codes.InvalidArgument,
	} {
		_, err := tracker.GetTask(as(meera), &trackerv1.GetTaskRequest{Task: name})
		wantCode(t, err, want)
	}
}

func TestDevelopersCannotCreateTasks(t *testing.T) {
	tracker, _ := setupProject(t)
	request := &trackerv1.CreateTaskRequest{ProjectKey: "CHK", Title: "Mine"}
	_, err := tracker.CreateTask(as(meera), request)
	wantCode(t, err, codes.PermissionDenied)
	_, err = tracker.CreateTask(as(asha), request) // admins can
	wantCode(t, err, codes.OK)
	_, err = tracker.CreateTask(as(ravi), &trackerv1.CreateTaskRequest{ProjectKey: "CHK"})
	wantCode(t, err, codes.InvalidArgument)
}

func TestTasksCreatedTogetherGetDifferentNumbers(t *testing.T) {
	tracker, _ := setupProject(t)
	const count = 20
	keys := make([]string, count)
	var wait sync.WaitGroup
	for i := range count {
		wait.Go(func() {
			response, err := tracker.CreateTask(as(ravi), &trackerv1.CreateTaskRequest{ProjectKey: "CHK", Title: "Task"})
			if err != nil {
				t.Error(err)
			}
			keys[i] = response.GetTask().GetKey()
		})
	}
	wait.Wait()
	for i := range count {
		if key := fmt.Sprintf("CHK-%d", i+1); !slices.Contains(keys, key) {
			t.Errorf("%s is missing from %v", key, keys)
		}
	}
}

func TestListTasksInPages(t *testing.T) {
	tracker, _ := setupProject(t)
	for i := range 5 {
		createTask(t, tracker, fmt.Sprint("Task ", i+1))
	}
	var sizes []int
	token := ""
	for {
		page, err := tracker.ListTasks(as(meera), &trackerv1.ListTasksRequest{ProjectKey: "CHK", PageSize: 2, PageToken: token})
		if err != nil {
			t.Fatal(err)
		}
		sizes = append(sizes, len(page.GetTasks()))
		if token = page.GetNextPageToken(); token == "" {
			break
		}
	}
	if !slices.Equal(sizes, []int{2, 2, 1}) {
		t.Errorf("page sizes %v", sizes)
	}

	done, err := tracker.ListTasks(as(meera), &trackerv1.ListTasksRequest{
		ProjectKey: "CHK", State: trackerv1.TaskState_TASK_STATE_DONE,
	})
	if err != nil || len(done.GetTasks()) != 0 {
		t.Errorf("done tasks: %v, %v", done, err)
	}
	_, err = tracker.ListTasks(as(meera), &trackerv1.ListTasksRequest{ProjectKey: "CHK", PageToken: "x"})
	wantCode(t, err, codes.InvalidArgument)
}

func TestTrackerKeepsWorkingWhenIdentityStops(t *testing.T) {
	tracker, identity := setupProject(t)
	identity.down = true

	task := createTask(t, tracker, "Still works")
	if task.GetCreatedBy().GetName() != "Ravi" {
		t.Errorf("name comes from the cache, got %q", task.GetCreatedBy().GetName())
	}
	// Asha was never cached. Her task is created, only her name is missing.
	_, err := tracker.CreateTask(as(asha), &trackerv1.CreateTaskRequest{ProjectKey: "CHK", Title: "By Asha"})
	wantCode(t, err, codes.OK)
	// A member that Tracker has never seen cannot be checked.
	_, err = tracker.AddProjectMember(as(asha), &trackerv1.AddProjectMemberRequest{
		ProjectKey: "CHK", MemberId: oldTimer, Role: trackerv1.ProjectRole_PROJECT_ROLE_MENTOR,
	})
	wantCode(t, err, codes.Unavailable)
}

func TestOldMemberVersionsAreIgnored(t *testing.T) {
	tracker, _ := setupProject(t)
	ctx := context.Background()
	id := uuid.MustParse(ravi)
	for _, m := range []store.Member{{Version: 3, Name: "Ravi K"}, {Version: 2, Name: "Old name"}} {
		m.ID, m.Kind, m.Status = id, "human", "active"
		if err := tracker.store.SaveMember(ctx, m); err != nil {
			t.Fatal(err)
		}
	}
	member, err := tracker.store.Member(ctx, id)
	if err != nil || member.Name != "Ravi K" || member.Version != 3 {
		t.Errorf("got %+v, %v", member, err)
	}
}

func TestMemberEventsUpdateTheCache(t *testing.T) {
	tracker, identity := setupProject(t)
	task := createTask(t, tracker, "Dark mode").GetKey()
	mustHandoff(t, tracker, task, meera)
	identity.down = true // the event is enough

	event := func(name string, version uint64, memberStatus identityv1.MemberStatus) {
		t.Helper()
		err := tracker.SaveMember(t.Context(), &identityv1.Member{
			MemberId: meera, DisplayName: name, Version: version, Status: memberStatus,
			Kind: identityv1.MemberKind_MEMBER_KIND_HUMAN,
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	active, graduated := identityv1.MemberStatus_MEMBER_STATUS_ACTIVE, identityv1.MemberStatus_MEMBER_STATUS_GRADUATED
	assignee := func() *trackerv1.Person { return getTask(t, tracker, ravi, task).GetTask().GetAssignee() }

	event("Meera Kapoor", 3, active)
	event("Meera", 2, active) // an old event that arrives late
	event("Someone", 9, 0)    // a status that we do not know
	if got := assignee(); got.GetName() != "Meera Kapoor" || got.GetHasLeft() {
		t.Errorf("got %v", got)
	}
	event("Meera Kapoor", 4, graduated)
	if !assignee().GetHasLeft() {
		t.Error("the task should show that Meera has left")
	}
}

func TestGetPersonShowsOnlySharedProjects(t *testing.T) {
	tracker, identity := setupProject(t)
	// Ravi leads a second project, and Meera is not in it.
	if _, err := tracker.CreateProject(as(asha), &trackerv1.CreateProjectRequest{Key: "NB", Name: "Noticeboard", LeadId: ravi}); err != nil {
		t.Fatal(err)
	}
	projects := func(viewer, member string) []string {
		t.Helper()
		response, err := tracker.GetPerson(as(viewer), &trackerv1.GetPersonRequest{MemberId: member})
		if err != nil {
			t.Fatal(err)
		}
		var result []string
		for _, p := range response.GetProjects() {
			result = append(result, fmt.Sprint(p.GetProjectKey(), p.GetRoles()))
		}
		return result
	}
	mentor := "[PROJECT_ROLE_MENTOR]"
	if got := projects(meera, ravi); !slices.Equal(got, []string{"CHK" + mentor}) {
		t.Errorf("Meera sees %v", got) // NB must stay hidden
	}
	if got := projects(asha, ravi); !slices.Equal(got, []string{"CHK" + mentor, "NB" + mentor}) {
		t.Errorf("Asha sees %v", got)
	}
	if got := projects(nobody, ravi); got != nil {
		t.Errorf("a stranger sees %v", got)
	}

	identity.down = true // Ravi is in the cache, so this still works
	response, err := tracker.GetPerson(as(meera), &trackerv1.GetPersonRequest{MemberId: ravi})
	if err != nil || response.GetPerson().GetName() != "Ravi" {
		t.Errorf("got %v, %v", response, err)
	}
	identity.down = false
	_, err = tracker.GetPerson(as(meera), &trackerv1.GetPersonRequest{MemberId: nobody})
	wantCode(t, err, codes.NotFound)
	_, err = tracker.GetPerson(as(meera), &trackerv1.GetPersonRequest{MemberId: "ravi"})
	wantCode(t, err, codes.InvalidArgument)
}

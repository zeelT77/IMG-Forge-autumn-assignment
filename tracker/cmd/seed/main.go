// Sample projects and tasks. Start Identity and Tracker first, and add the sample
// members. Then, from tracker/:  go run ./cmd/seed
//
// It does everything through Tracker's own rpcs, as the people who would really do
// it. So the timelines look real, and no rule is skipped. A project that already
// exists is left alone.
package main

import (
	"cmp"
	"context"
	"fmt"
	"os"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"

	identityv1 "forge/tracker/gen/forge/identity/v1"
	trackerv1 "forge/tracker/gen/forge/tracker/v1"
)

// The sample members from identity/seed/dev.sql.
var ids = map[string]string{
	"asha":  "00000000-0000-4000-8000-000000000001", // admin
	"ravi":  "00000000-0000-4000-8000-000000000002",
	"meera": "00000000-0000-4000-8000-000000000003",
	"kabir": "00000000-0000-4000-8000-000000000004",
	"isha":  "00000000-0000-4000-8000-000000000005",
}

// The AI agents do not comment on tasks that were created under this name.
const sampleData = "sample-data"

type project struct {
	key, name, description string
	mentor                 string
	developers             []string
	labels                 map[string]string // name: color
	milestone              string
	tasks                  []task
}

type task struct {
	title, criteria string
	priority        trackerv1.TaskPriority
	kind            trackerv1.TaskType
	labels          []string
	developer       string // empty: nobody has it yet
	note            string // for the handoff
	due             int    // in days, 0 for no date
	estimate        uint32
	checklist       []string
	ticked          int         // how many steps are finished
	comments        [][2]string // who, what
	state           trackerv1.TaskState
	waitsFor        int // number of the task that must be finished first
}

const (
	low    = trackerv1.TaskPriority_TASK_PRIORITY_LOW
	medium = trackerv1.TaskPriority_TASK_PRIORITY_MEDIUM
	high   = trackerv1.TaskPriority_TASK_PRIORITY_HIGH
	urgent = trackerv1.TaskPriority_TASK_PRIORITY_URGENT

	feature = trackerv1.TaskType_TASK_TYPE_FEATURE
	bug     = trackerv1.TaskType_TASK_TYPE_BUG
	chore   = trackerv1.TaskType_TASK_TYPE_CHORE
	docs    = trackerv1.TaskType_TASK_TYPE_DOCS

	backlog    = trackerv1.TaskState_TASK_STATE_BACKLOG
	todo       = trackerv1.TaskState_TASK_STATE_TODO
	inProgress = trackerv1.TaskState_TASK_STATE_IN_PROGRESS
	inReview   = trackerv1.TaskState_TASK_STATE_IN_REVIEW
	blocked    = trackerv1.TaskState_TASK_STATE_BLOCKED
	done       = trackerv1.TaskState_TASK_STATE_DONE
)

var projects = []project{
	{
		key: "CHK", name: "Chakra", description: "The control panel of IMG.",
		mentor: "ravi", developers: []string{"meera", "kabir"},
		labels: map[string]string{"Frontend": "blue", "Backend": "teal", "Good first task": "green"}, milestone: "Demo",
		tasks: []task{
			{
				title: "Add dark mode", criteria: "- A switch in Settings\n- The choice survives a reload",
				priority: high, kind: feature, labels: []string{"Frontend"}, developer: "meera",
				note: "Start with the settings page.", due: 2, estimate: 5,
				checklist: []string{"Colors as variables", "Switch in Settings", "Check the contrast"}, ticked: 3,
				comments: [][2]string{{"meera", "The switch works, and all colors are easy to read."}},
				state:    inReview,
			},
			{
				title: "Log in with Channel i", criteria: "- People with an account can log in\n- Others see a clear message",
				priority: urgent, kind: feature, labels: []string{"Backend"}, developer: "kabir",
				note: "Ask me for the test account.", due: 4, estimate: 8, state: inProgress,
				comments: [][2]string{{"ravi", "How far are you?"}, {"kabir", "The redirect works. The answer from Channel i is next."}},
			},
			{
				title: "Page breaks on small phones", criteria: "- Nothing sticks out at 360 px",
				priority: high, kind: bug, labels: []string{"Frontend", "Good first task"}, developer: "meera",
				due: -1, estimate: 2, state: todo,
			},
			{
				title: "Show the profile photo from Channel i", criteria: "- The photo appears after the first login",
				priority: medium, kind: feature, labels: []string{"Backend"}, developer: "kabir", estimate: 3,
				state: blocked, waitsFor: 2,
			},
			{title: "Write the setup guide", criteria: "- A new member can start in 10 minutes", priority: medium, kind: docs, developer: "meera", estimate: 2, state: done},
			{title: "Update the packages", priority: low, kind: chore, labels: []string{"Good first task"}, state: backlog},
		},
	},
	{
		key: "NB", name: "Noticeboard", description: "Notices for the whole campus.",
		mentor: "ravi", developers: []string{"isha", "meera"},
		labels: map[string]string{"API": "purple", "Design": "orange"}, milestone: "First version",
		tasks: []task{
			{
				title: "List all notices", criteria: "- The newest one is first\n- 20 on one page",
				priority: high, kind: feature, labels: []string{"API"}, developer: "isha", note: "Your first task. Ask anything!",
				due: 6, estimate: 3, checklist: []string{"The address", "Pages", "A test"}, ticked: 1, state: inProgress,
			},
			{title: "Search in notices", criteria: "- Finds words in the title and the text", priority: medium, kind: feature, labels: []string{"API"}, estimate: 5, state: todo, waitsFor: 1},
			{title: "Dates show the wrong day", criteria: "- Everything is in Indian time", priority: urgent, kind: bug, developer: "meera", due: 1, estimate: 1, state: todo},
			{title: "New look for a single notice", priority: low, kind: feature, labels: []string{"Design"}, state: backlog},
		},
	},
}

type seeder struct {
	tracker trackerv1.TrackerServiceClient
	as      map[string]context.Context // a login for each person
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "could not add the sample data:", err)
		os.Exit(1)
	}
}

func run() error {
	identity, err := connect(cmp.Or(os.Getenv("IDENTITY_TARGET"), "127.0.0.1:50051"))
	if err != nil {
		return err
	}
	conn, err := connect(cmp.Or(os.Getenv("TRACKER_TARGET"), "127.0.0.1:50052"))
	if err != nil {
		return err
	}
	s := seeder{tracker: trackerv1.NewTrackerServiceClient(conn), as: map[string]context.Context{}}
	for name := range ids {
		if s.as[name], err = login(identityv1.NewIdentityServiceClient(identity), name+"@example.com"); err != nil {
			return fmt.Errorf("log in as %s: %w", name, err)
		}
	}
	for _, p := range projects {
		if err := s.add(p); err != nil {
			return fmt.Errorf("project %s: %w", p.key, err)
		}
	}
	return nil
}

func (s seeder) add(p project) error {
	admin, mentor := s.as["asha"], s.as[p.mentor]
	_, err := s.tracker.CreateProject(admin, &trackerv1.CreateProjectRequest{
		Key: p.key, Name: p.name, Description: p.description, LeadId: ids[p.mentor],
	})
	if status.Code(err) == codes.AlreadyExists {
		fmt.Printf("%s is already there, so it stays as it is\n", p.key)
		return nil
	}
	if err != nil {
		return err
	}
	for _, name := range p.developers {
		_, err := s.tracker.AddProjectMember(admin, &trackerv1.AddProjectMemberRequest{
			ProjectKey: p.key, MemberId: ids[name], Role: trackerv1.ProjectRole_PROJECT_ROLE_DEVELOPER,
		})
		if err != nil {
			return err
		}
	}
	labels := map[string]string{}
	for name, color := range p.labels {
		label, err := s.tracker.CreateLabel(mentor, &trackerv1.CreateLabelRequest{ProjectKey: p.key, Name: name, Color: color})
		if err != nil {
			return err
		}
		labels[name] = label.GetLabel().GetLabelId()
	}
	milestone, err := s.tracker.CreateMilestone(mentor, &trackerv1.CreateMilestoneRequest{
		ProjectKey: p.key, Name: p.milestone, DueDate: inDays(7),
	})
	if err != nil {
		return err
	}
	for i, t := range p.tasks {
		if err := s.addTask(p, t, labels, milestone.GetMilestone().GetMilestoneId()); err != nil {
			return fmt.Errorf("task %d: %w", i+1, err)
		}
	}
	fmt.Printf("%s: %d tasks\n", p.key, len(p.tasks))
	return nil
}

func (s seeder) addTask(p project, t task, labels map[string]string, milestone string) error {
	mentor := s.as[p.mentor]
	request := &trackerv1.CreateTaskRequest{
		ProjectKey: p.key, Title: t.title, AcceptanceCriteria: t.criteria,
		Priority: t.priority, Type: t.kind, Estimate: t.estimate, MilestoneId: milestone,
	}
	if t.due != 0 {
		request.DueDate = inDays(t.due)
	}
	for _, name := range t.labels {
		request.LabelIds = append(request.LabelIds, labels[name])
	}
	created, err := s.tracker.CreateTask(mentor, request)
	if err != nil {
		return err
	}
	key := created.GetTask().GetKey()

	for i, text := range t.checklist {
		added, err := s.tracker.AddChecklistItem(mentor, &trackerv1.AddChecklistItemRequest{Task: key, Text: text})
		if err != nil {
			return err
		}
		if i < t.ticked {
			_, err := s.tracker.UpdateChecklistItem(mentor, &trackerv1.UpdateChecklistItemRequest{
				Task: key, ItemId: added.GetItem().GetItemId(), Done: proto.Bool(true),
			})
			if err != nil {
				return err
			}
		}
	}
	if t.waitsFor != 0 {
		_, err := s.tracker.AddBlocker(mentor, &trackerv1.AddBlockerRequest{Task: key, BlockedBy: fmt.Sprintf("%s-%d", p.key, t.waitsFor)})
		if err != nil {
			return err
		}
	}
	worker := mentor
	if t.developer != "" {
		worker = s.as[t.developer]
		_, err := s.tracker.HandoffTask(mentor, &trackerv1.HandoffTaskRequest{Task: key, AssigneeId: ids[t.developer], Note: t.note})
		if err != nil {
			return err
		}
	}
	for _, c := range t.comments {
		if _, err := s.tracker.AddComment(s.as[c[0]], &trackerv1.AddCommentRequest{Task: key, Body: c[1]}); err != nil {
			return err
		}
	}
	return s.moveTo(mentor, worker, key, t.state)
}

// moveTo takes the way that people take: work, submit, and a mentor approves.
func (s seeder) moveTo(mentor, worker context.Context, key string, state trackerv1.TaskState) error {
	if state == inReview || state == done {
		if err := s.moveTo(mentor, worker, key, inProgress); err != nil {
			return err
		}
		if _, err := s.tracker.SubmitForReview(worker, &trackerv1.SubmitForReviewRequest{Task: key}); err != nil {
			return err
		}
		if state == inReview {
			return nil
		}
		_, err := s.tracker.ApproveTask(mentor, &trackerv1.ApproveTaskRequest{Task: key, Note: "Clear and short. Thank you!"})
		return err
	}
	_, err := s.tracker.UpdateTask(worker, &trackerv1.UpdateTaskRequest{Task: key, State: &state})
	return err
}

func inDays(days int) string { return time.Now().AddDate(0, 0, days).Format(time.DateOnly) }

func connect(address string) (*grpc.ClientConn, error) {
	return grpc.NewClient(address, grpc.WithTransportCredentials(insecure.NewCredentials()))
}

// login returns a context that sends the member's token with every call.
func login(identity identityv1.IdentityServiceClient, email string) (context.Context, error) {
	response, err := identity.LoginEmail(context.Background(), &identityv1.LoginEmailRequest{Email: email, Password: "forge-dev"})
	if err != nil {
		return nil, err
	}
	token := response.GetSession().GetAccessToken()
	return metadata.AppendToOutgoingContext(context.Background(), "authorization", "Bearer "+token,
		"x-correlation-id", sampleData), nil
}

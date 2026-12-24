// A tour of Tracker with the sample members. Start Identity and Tracker first,
// then run it from tracker/:  go run ./cmd/demo
package main

import (
	"context"
	"fmt"
	"log"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"

	identityv1 "forge/tracker/gen/forge/identity/v1"
	trackerv1 "forge/tracker/gen/forge/tracker/v1"
)

const (
	ravi  = "00000000-0000-4000-8000-000000000002"
	meera = "00000000-0000-4000-8000-000000000003"
)

func main() {
	identity := identityv1.NewIdentityServiceClient(connect("127.0.0.1:50051"))
	tracker := trackerv1.NewTrackerServiceClient(connect("127.0.0.1:50052"))

	fmt.Println("1. Asha (admin) logs in and creates a project led by Ravi")
	asAsha := login(identity, "asha@example.com")
	_, err := tracker.CreateProject(asAsha, &trackerv1.CreateProjectRequest{
		Key: "CHK", Name: "Chakra", LeadId: ravi,
	})
	if status.Code(err) == codes.AlreadyExists {
		fmt.Println("   CHK already exists, using it")
	} else {
		check(err)
		fmt.Println("   created CHK")
	}

	fmt.Println("2. Asha adds Meera as a developer")
	added, err := tracker.AddProjectMember(asAsha, &trackerv1.AddProjectMemberRequest{
		ProjectKey: "CHK", MemberId: meera, Role: trackerv1.ProjectRole_PROJECT_ROLE_DEVELOPER,
	})
	check(err)
	fmt.Println("   added", added.GetMember().GetName())

	fmt.Println("3. Ravi (mentor) creates a task")
	asRavi := login(identity, "ravi@example.com")
	created, err := tracker.CreateTask(asRavi, &trackerv1.CreateTaskRequest{
		ProjectKey:         "CHK",
		Title:              "Add dark mode",
		AcceptanceCriteria: "- A switch in settings\n- The choice is remembered",
		Priority:           trackerv1.TaskPriority_TASK_PRIORITY_HIGH,
	})
	check(err)
	fmt.Println("   created", created.GetTask().GetKey())

	key := created.GetTask().GetKey()

	fmt.Println("4. Ravi hands it to Meera, with a note")
	assigned, err := tracker.HandoffTask(asRavi, &trackerv1.HandoffTaskRequest{
		Task: key, AssigneeId: meera, Note: "Start with the settings page",
	})
	check(err)
	fmt.Println("   now assigned to", assigned.GetTask().GetAssignee().GetName())

	fmt.Println("5. Meera works on it, comments, and sends it to review")
	asMeera := login(identity, "meera@example.com")
	move(asMeera, tracker, key, trackerv1.TaskState_TASK_STATE_IN_PROGRESS)
	_, err = tracker.AddComment(asMeera, &trackerv1.AddCommentRequest{Task: key, Body: "The switch works now"})
	check(err)
	submitted, err := tracker.SubmitForReview(asMeera, &trackerv1.SubmitForReviewRequest{Task: key})
	check(err)
	fmt.Println("   submitted, now", submitted.GetTask().GetState())

	fmt.Println("6. Meera tries to approve her own task")
	_, err = tracker.ApproveTask(asMeera, &trackerv1.ApproveTaskRequest{Task: key})
	fmt.Printf("   refused: %s\n", status.Convert(err).Message())

	fmt.Println("7. Ravi approves it")
	approved, err := tracker.ApproveTask(asRavi, &trackerv1.ApproveTaskRequest{Task: key})
	check(err)
	fmt.Println("   now", approved.GetTask().GetState())

	fmt.Printf("\nTimeline of %s\n", key)
	details, err := tracker.GetTask(asRavi, &trackerv1.GetTaskRequest{Task: key})
	check(err)
	for _, a := range details.GetTimeline() {
		what := a.GetType()
		if a.GetToPerson() != nil {
			what += " to " + a.GetToPerson().GetName()
		} else if a.GetData()["to"] != "" {
			what += ": " + a.GetData()["from"] + " -> " + a.GetData()["to"]
		}
		fmt.Printf("   %s  %-8s %s\n", a.GetCreatedAt().AsTime().Local().Format("15:04:05"), a.GetActor().GetName(), what)
	}
}

func move(ctx context.Context, tracker trackerv1.TrackerServiceClient, task string, state trackerv1.TaskState) {
	_, err := tracker.UpdateTask(ctx, &trackerv1.UpdateTaskRequest{Task: task, State: &state})
	check(err)
	fmt.Println("   moved to", state)
}

func connect(addr string) *grpc.ClientConn {
	conn, err := grpc.NewClient(addr, grpc.WithTransportCredentials(insecure.NewCredentials()))
	check(err)
	return conn
}

// login returns a context that sends the member's token with every call.
func login(identity identityv1.IdentityServiceClient, email string) context.Context {
	response, err := identity.LoginEmail(context.Background(), &identityv1.LoginEmailRequest{
		Email: email, Password: "forge-dev",
	})
	check(err)
	token := response.GetSession().GetAccessToken()
	return metadata.AppendToOutgoingContext(context.Background(), "authorization", "Bearer "+token)
}

func check(err error) {
	if err != nil {
		log.Fatal(err)
	}
}

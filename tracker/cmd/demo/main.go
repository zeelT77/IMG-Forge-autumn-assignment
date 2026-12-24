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

	fmt.Println("4. Meera (developer) tries to create a task")
	asMeera := login(identity, "meera@example.com")
	_, err = tracker.CreateTask(asMeera, &trackerv1.CreateTaskRequest{ProjectKey: "CHK", Title: "My own task"})
	fmt.Printf("   refused: %s\n", status.Convert(err).Message())

	fmt.Println("5. Meera lists the tasks")
	list, err := tracker.ListTasks(asMeera, &trackerv1.ListTasksRequest{ProjectKey: "CHK"})
	check(err)
	for _, task := range list.GetTasks() {
		fmt.Printf("   %-7s %-20s %-22s by %s\n",
			task.GetKey(), task.GetTitle(), task.GetState(), task.GetCreatedBy().GetName())
	}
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

package service

import (
	"fmt"

	"google.golang.org/protobuf/types/known/timestamppb"

	identityv1 "forge/tracker/gen/forge/identity/v1"
	trackerv1 "forge/tracker/gen/forge/tracker/v1"
	"forge/tracker/internal/store"
)

// The contract uses numbered enums, the database uses words. These tables
// connect the two.
var (
	memberKindNames = map[identityv1.MemberKind]string{
		identityv1.MemberKind_MEMBER_KIND_HUMAN: "human",
		identityv1.MemberKind_MEMBER_KIND_BOT:   "bot",
	}
	memberStatusNames = map[identityv1.MemberStatus]string{
		identityv1.MemberStatus_MEMBER_STATUS_ACTIVE:      "active",
		identityv1.MemberStatus_MEMBER_STATUS_DEACTIVATED: "deactivated",
		identityv1.MemberStatus_MEMBER_STATUS_GRADUATED:   "graduated",
	}
	roleNames = map[trackerv1.ProjectRole]string{
		trackerv1.ProjectRole_PROJECT_ROLE_MENTOR:    "mentor",
		trackerv1.ProjectRole_PROJECT_ROLE_DEVELOPER: "developer",
	}
	projectStatusNames = map[trackerv1.ProjectStatus]string{
		trackerv1.ProjectStatus_PROJECT_STATUS_ACTIVE:   "active",
		trackerv1.ProjectStatus_PROJECT_STATUS_ARCHIVED: "archived",
	}
	stateNames = map[trackerv1.TaskState]string{
		trackerv1.TaskState_TASK_STATE_BACKLOG:     "backlog",
		trackerv1.TaskState_TASK_STATE_TODO:        "todo",
		trackerv1.TaskState_TASK_STATE_IN_PROGRESS: "in_progress",
		trackerv1.TaskState_TASK_STATE_IN_REVIEW:   "in_review",
		trackerv1.TaskState_TASK_STATE_BLOCKED:     "blocked",
		trackerv1.TaskState_TASK_STATE_DONE:        "done",
		trackerv1.TaskState_TASK_STATE_CANCELLED:   "cancelled",
	}
	priorityNames = map[trackerv1.TaskPriority]string{
		trackerv1.TaskPriority_TASK_PRIORITY_LOW:    "low",
		trackerv1.TaskPriority_TASK_PRIORITY_MEDIUM: "medium",
		trackerv1.TaskPriority_TASK_PRIORITY_HIGH:   "high",
		trackerv1.TaskPriority_TASK_PRIORITY_URGENT: "urgent",
	}
	typeNames = map[trackerv1.TaskType]string{
		trackerv1.TaskType_TASK_TYPE_FEATURE: "feature",
		trackerv1.TaskType_TASK_TYPE_BUG:     "bug",
		trackerv1.TaskType_TASK_TYPE_CHORE:   "chore",
		trackerv1.TaskType_TASK_TYPE_DOCS:    "docs",
	}
)

// enumOf finds the enum for a word from the database.
func enumOf[E comparable](names map[E]string, word string) E {
	for value, name := range names {
		if name == word {
			return value
		}
	}
	var unspecified E
	return unspecified
}

func personToProto(p store.Person) *trackerv1.Person {
	return &trackerv1.Person{MemberId: p.ID.String(), Name: p.Name, AvatarUrl: p.AvatarURL}
}

func projectToProto(p store.Project) *trackerv1.Project {
	return &trackerv1.Project{
		ProjectId:   p.ID.String(),
		Key:         p.Key,
		Name:        p.Name,
		Description: p.Description,
		GithubRepo:  p.GithubRepo,
		Lead:        personToProto(p.Lead),
		Status:      enumOf(projectStatusNames, p.Status),
	}
}

func taskToProto(t store.Task) *trackerv1.Task {
	task := &trackerv1.Task{
		TaskId:             t.ID.String(),
		Key:                fmt.Sprintf("%s-%d", t.ProjectKey, t.Number),
		Title:              t.Title,
		Description:        t.Description,
		AcceptanceCriteria: t.AcceptanceCriteria,
		State:              enumOf(stateNames, t.State),
		Priority:           enumOf(priorityNames, t.Priority),
		Type:               enumOf(typeNames, t.Type),
		CreatedBy:          personToProto(t.CreatedBy),
		Version:            uint32(t.Version),
		CreatedAt:          timestamppb.New(t.CreatedAt),
		UpdatedAt:          timestamppb.New(t.UpdatedAt),
	}
	if t.Assignee != nil {
		task.Assignee = personToProto(*t.Assignee)
	}
	return task
}

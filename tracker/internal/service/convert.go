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
	visibilityNames = map[trackerv1.CommentVisibility]string{
		trackerv1.CommentVisibility_COMMENT_VISIBILITY_PUBLIC:   "public",
		trackerv1.CommentVisibility_COMMENT_VISIBILITY_INTERNAL: "internal",
	}
	pullRequestStateNames = map[trackerv1.PullRequestState]string{
		trackerv1.PullRequestState_PULL_REQUEST_STATE_DRAFT:  "draft",
		trackerv1.PullRequestState_PULL_REQUEST_STATE_OPEN:   "open",
		trackerv1.PullRequestState_PULL_REQUEST_STATE_MERGED: "merged",
		trackerv1.PullRequestState_PULL_REQUEST_STATE_CLOSED: "closed",
	}
	checkStateNames = map[trackerv1.CheckState]string{
		trackerv1.CheckState_CHECK_STATE_RUNNING:   "running",
		trackerv1.CheckState_CHECK_STATE_PASSED:    "passed",
		trackerv1.CheckState_CHECK_STATE_FAILED:    "failed",
		trackerv1.CheckState_CHECK_STATE_CANCELLED: "cancelled",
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
	return &trackerv1.Person{MemberId: p.ID.String(), Name: p.Name, AvatarUrl: p.AvatarURL, HasLeft: p.HasLeft}
}

func optionalPerson(p *store.Person) *trackerv1.Person {
	if p == nil {
		return nil
	}
	return personToProto(*p)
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

func labelToProto(l store.Label) *trackerv1.Label {
	return &trackerv1.Label{LabelId: l.ID.String(), Name: l.Name, Color: l.Color}
}

func milestoneToProto(m store.Milestone) *trackerv1.Milestone {
	return &trackerv1.Milestone{
		MilestoneId: m.ID.String(), Name: m.Name, DueDate: m.DueDate,
		TasksDone: uint32(m.TasksDone), TasksTotal: uint32(m.TasksTotal),
	}
}

func itemToProto(i store.ChecklistItem) *trackerv1.ChecklistItem {
	return &trackerv1.ChecklistItem{ItemId: i.ID.String(), Text: i.Text, Done: i.Done}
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
		Assignee:           optionalPerson(t.Assignee),
		Version:            uint32(t.Version),
		CreatedAt:          timestamppb.New(t.CreatedAt),
		UpdatedAt:          timestamppb.New(t.UpdatedAt),
		Reviewer:           optionalPerson(t.Reviewer),
		DueDate:            t.DueDate,
		Estimate:           uint32(t.Estimate),
		ChecklistDone:      uint32(t.ChecklistDone),
		ChecklistTotal:     uint32(t.ChecklistTotal),
		OpenBlockers:       uint32(t.OpenBlockers),
	}
	for _, label := range t.Labels {
		task.Labels = append(task.Labels, labelToProto(label))
	}
	for _, pr := range t.PullRequests {
		task.PullRequests = append(task.PullRequests, pullRequestToProto(pr))
	}
	if t.Milestone != nil {
		task.Milestone = milestoneToProto(*t.Milestone)
	}
	return task
}

func pullRequestToProto(p store.PullRequest) *trackerv1.PullRequest {
	pr := &trackerv1.PullRequest{
		Number: uint32(p.Number), Title: p.Title, Url: p.URL, Branch: p.Branch, Author: p.Author,
		State: enumOf(pullRequestStateNames, p.State),
	}
	for _, check := range p.Checks {
		pr.Checks = append(pr.Checks, &trackerv1.Check{
			Name: check.Name, State: enumOf(checkStateNames, check.State), Url: check.URL,
		})
	}
	return pr
}

func tasksToProto(tasks []store.Task) []*trackerv1.Task {
	var result []*trackerv1.Task
	for _, task := range tasks {
		result = append(result, taskToProto(task))
	}
	return result
}

func commentToProto(c store.Comment) *trackerv1.Comment {
	comment := &trackerv1.Comment{
		CommentId:  c.ID.String(),
		Author:     personToProto(c.Author),
		Body:       c.Body,
		Visibility: enumOf(visibilityNames, c.Visibility),
		CreatedAt:  timestamppb.New(c.CreatedAt),
	}
	for _, member := range c.Mentions {
		comment.Mentions = append(comment.Mentions, personToProto(member))
	}
	return comment
}

func activityToProto(a store.Activity) *trackerv1.Activity {
	return &trackerv1.Activity{
		ActivityId: a.ID.String(),
		Type:       a.Type,
		Actor:      optionalPerson(a.Actor),
		Data:       a.Data,
		FromPerson: optionalPerson(a.FromPerson),
		ToPerson:   optionalPerson(a.ToPerson),
		LinkUrl:    a.LinkURL,
		CreatedAt:  timestamppb.New(a.CreatedAt),
	}
}

func runToProto(r store.AgentRun) *trackerv1.AgentRun {
	run := &trackerv1.AgentRun{
		RunId: r.ID.String(), Agent: r.Agent, ProjectKey: r.ProjectKey, TaskKey: r.TaskKey,
		State: enumOf(runStateNames, r.State), Summary: r.Summary, Model: r.Model,
		CorrelationId: r.CorrelationID, StartedAt: timestamppb.New(r.StartedAt),
	}
	if r.FinishedAt != nil {
		run.FinishedAt = timestamppb.New(*r.FinishedAt)
	}
	for _, step := range r.Steps {
		run.Steps = append(run.Steps, &trackerv1.AgentStep{
			Name: step.Name, Input: step.Input, Output: step.Output, Failed: step.Failed,
			Milliseconds: step.Milliseconds,
		})
	}
	return run
}

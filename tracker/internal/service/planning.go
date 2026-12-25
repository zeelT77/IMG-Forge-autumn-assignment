package service

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	trackerv1 "forge/tracker/gen/forge/tracker/v1"
	"forge/tracker/internal/store"
)

const (
	maxNameLength     = 40
	maxItemLength     = 200
	maxChecklistItems = 50
)

var (
	labelColors = []string{"gray", "red", "orange", "yellow", "green", "teal", "blue", "purple"}
	estimates   = []uint32{0, 1, 2, 3, 5, 8}
)

// ---- Labels and milestones ----

// planned finds a project that the caller may plan: a mentor or an admin.
func (t *Tracker) planned(ctx context.Context, key string) (store.Project, error) {
	project, can, err := t.projectAccess(ctx, key)
	if err != nil {
		return project, err
	}
	if !can.manage {
		return project, status.Error(codes.PermissionDenied, "only mentors of this project can do this")
	}
	return project, notArchived(project)
}

func (t *Tracker) CreateLabel(
	ctx context.Context, request *trackerv1.CreateLabelRequest,
) (*trackerv1.CreateLabelResponse, error) {
	project, err := t.planned(ctx, request.GetProjectKey())
	if err != nil {
		return nil, err
	}
	name, err := shortText(request.GetName(), "name", maxNameLength)
	if err != nil {
		return nil, err
	}
	if !slices.Contains(labelColors, request.GetColor()) {
		return nil, status.Errorf(codes.InvalidArgument, "color must be one of %s", strings.Join(labelColors, ", "))
	}
	label, err := t.store.CreateLabel(ctx, project.ID, store.Label{Name: name, Color: request.GetColor()})
	if err != nil {
		return nil, planningError(err, "label", name)
	}
	return &trackerv1.CreateLabelResponse{Label: labelToProto(label)}, nil
}

func (t *Tracker) DeleteLabel(
	ctx context.Context, request *trackerv1.DeleteLabelRequest,
) (*trackerv1.DeleteLabelResponse, error) {
	project, err := t.planned(ctx, request.GetProjectKey())
	if err != nil {
		return nil, err
	}
	id, err := parseID(request.GetLabelId(), "label ID")
	if err != nil {
		return nil, err
	}
	if err := t.store.DeleteLabel(ctx, project.ID, id); err != nil {
		return nil, planningError(err, "label", "")
	}
	return &trackerv1.DeleteLabelResponse{}, nil
}

func (t *Tracker) CreateMilestone(
	ctx context.Context, request *trackerv1.CreateMilestoneRequest,
) (*trackerv1.CreateMilestoneResponse, error) {
	project, err := t.planned(ctx, request.GetProjectKey())
	if err != nil {
		return nil, err
	}
	name, err := shortText(request.GetName(), "name", maxNameLength)
	if err != nil {
		return nil, err
	}
	if err := checkDate(request.GetDueDate()); err != nil {
		return nil, err
	}
	milestone, err := t.store.CreateMilestone(ctx, project.ID, store.Milestone{Name: name, DueDate: request.GetDueDate()})
	if err != nil {
		return nil, planningError(err, "milestone", name)
	}
	return &trackerv1.CreateMilestoneResponse{Milestone: milestoneToProto(milestone)}, nil
}

func (t *Tracker) UpdateMilestone(
	ctx context.Context, request *trackerv1.UpdateMilestoneRequest,
) (*trackerv1.UpdateMilestoneResponse, error) {
	project, err := t.planned(ctx, request.GetProjectKey())
	if err != nil {
		return nil, err
	}
	id, err := parseID(request.GetMilestoneId(), "milestone ID")
	if err != nil {
		return nil, err
	}
	name, err := shortText(request.GetName(), "name", maxNameLength)
	if err != nil {
		return nil, err
	}
	if err := checkDate(request.GetDueDate()); err != nil {
		return nil, err
	}
	err = t.store.UpdateMilestone(ctx, project.ID, store.Milestone{ID: id, Name: name, DueDate: request.GetDueDate()})
	if err != nil {
		return nil, planningError(err, "milestone", name)
	}
	milestones, err := t.store.Milestones(ctx, project.ID)
	if err != nil {
		return nil, databaseError(err)
	}
	for _, milestone := range milestones {
		if milestone.ID == id {
			return &trackerv1.UpdateMilestoneResponse{Milestone: milestoneToProto(milestone)}, nil
		}
	}
	return nil, planningError(store.ErrNotFound, "milestone", "")
}

func (t *Tracker) DeleteMilestone(
	ctx context.Context, request *trackerv1.DeleteMilestoneRequest,
) (*trackerv1.DeleteMilestoneResponse, error) {
	project, err := t.planned(ctx, request.GetProjectKey())
	if err != nil {
		return nil, err
	}
	id, err := parseID(request.GetMilestoneId(), "milestone ID")
	if err != nil {
		return nil, err
	}
	if err := t.store.DeleteMilestone(ctx, project.ID, id); err != nil {
		return nil, planningError(err, "milestone", "")
	}
	return &trackerv1.DeleteMilestoneResponse{}, nil
}

func planningError(err error, what, name string) error {
	switch {
	case errors.Is(err, store.ErrNotFound):
		return status.Errorf(codes.NotFound, "no such %s", what)
	case errors.Is(err, store.ErrNameTaken):
		return status.Errorf(codes.AlreadyExists, "there is already a %s called %q", what, name)
	default:
		return databaseError(err)
	}
}

// ---- The planning fields of a task ----

// planRequest is what a caller wants to change. Nil means: leave it as it is.
type planRequest struct {
	dueDate     *string
	estimate    *uint32
	milestoneID *string
	reviewerID  *string
	labels      *trackerv1.LabelIds
}

// plan is the same after it has been checked.
type plan struct {
	dueDate      *string
	estimate     *int32
	setMilestone bool
	milestone    *store.Milestone
	setReviewer  bool
	reviewer     *store.Person
	setLabels    bool
	labels       []store.Label
}

// checkPlan makes sure that everything exists and belongs to the project.
func (t *Tracker) checkPlan(ctx context.Context, project store.Project, r planRequest) (plan, error) {
	var p plan
	if r.dueDate != nil {
		if err := checkDate(*r.dueDate); err != nil {
			return p, err
		}
		p.dueDate = r.dueDate
	}
	if r.estimate != nil {
		if !slices.Contains(estimates, *r.estimate) {
			return p, status.Error(codes.InvalidArgument, "estimate must be 1, 2, 3, 5 or 8")
		}
		size := int32(*r.estimate)
		p.estimate = &size
	}
	if r.milestoneID != nil {
		p.setMilestone = true
		if *r.milestoneID != "" {
			milestones, err := t.store.Milestones(ctx, project.ID)
			if err != nil {
				return p, databaseError(err)
			}
			i := slices.IndexFunc(milestones, func(m store.Milestone) bool { return m.ID.String() == *r.milestoneID })
			if i < 0 {
				return p, status.Errorf(codes.InvalidArgument, "%s has no such milestone", project.Key)
			}
			p.milestone = &milestones[i]
		}
	}
	if r.reviewerID != nil {
		p.setReviewer = true
		if *r.reviewerID != "" {
			reviewer, err := t.activeMember(ctx, *r.reviewerID)
			if err != nil {
				return p, err
			}
			mentors, err := t.mentorIDs(ctx, project)
			if err != nil {
				return p, err
			}
			if !slices.Contains(mentors, reviewer.ID) {
				return p, status.Errorf(codes.FailedPrecondition, "%s is not a mentor of %s", reviewer.Name, project.Key)
			}
			p.reviewer = &store.Person{ID: reviewer.ID}
		}
	}
	if r.labels != nil {
		p.setLabels = true
		if len(r.labels.GetLabelIds()) > 0 {
			all, err := t.store.Labels(ctx, project.ID)
			if err != nil {
				return p, databaseError(err)
			}
			for _, label := range all { // keeps them in order, and drops repeated ones
				if slices.Contains(r.labels.GetLabelIds(), label.ID.String()) {
					p.labels = append(p.labels, label)
				}
			}
			for _, id := range r.labels.GetLabelIds() {
				if !slices.ContainsFunc(p.labels, func(l store.Label) bool { return l.ID.String() == id }) {
					return p, status.Errorf(codes.InvalidArgument, "%s has no such label", project.Key)
				}
			}
		}
	}
	return p, nil
}

// apply puts the checked values on the task, and says what changed.
func (p plan) apply(task *store.Task) []store.Change {
	var changes []store.Change
	if p.dueDate != nil && *p.dueDate != task.DueDate {
		changes = append(changes, fromTo("due_date_changed", task.DueDate, *p.dueDate))
		task.DueDate = *p.dueDate
	}
	if p.estimate != nil && *p.estimate != task.Estimate {
		size := func(n int32) string {
			if n == 0 {
				return ""
			}
			return fmt.Sprint(n)
		}
		changes = append(changes, fromTo("estimate_changed", size(task.Estimate), size(*p.estimate)))
		task.Estimate = *p.estimate
	}
	if p.setMilestone {
		var from, to string
		if task.Milestone != nil {
			from = task.Milestone.Name
		}
		if p.milestone != nil {
			to = p.milestone.Name
		}
		if from != to {
			changes = append(changes, fromTo("milestone_changed", from, to))
			task.Milestone = p.milestone
		}
	}
	if p.setReviewer {
		change := store.Change{Type: "reviewer_changed", Data: map[string]string{}}
		var from, to uuid.UUID
		if task.Reviewer != nil {
			from = task.Reviewer.ID
			change.Data["from_id"] = from.String()
		}
		if p.reviewer != nil {
			to = p.reviewer.ID
			change.Data["to_id"] = to.String()
		}
		if from != to {
			task.Reviewer = p.reviewer
			if task.State == "in_review" && p.reviewer != nil {
				change.Notify = askForReview(task, nil)
			}
			changes = append(changes, change)
		}
	}
	if p.setLabels {
		names := func(labels []store.Label) string {
			var words []string
			for _, label := range labels {
				words = append(words, label.Name)
			}
			return strings.Join(words, ", ")
		}
		if from, to := names(task.Labels), names(p.labels); from != to {
			changes = append(changes, fromTo("labels_changed", from, to))
			task.Labels = p.labels
		}
	}
	return changes
}

// mentorIDs lists the people who can review in a project.
func (t *Tracker) mentorIDs(ctx context.Context, project store.Project) ([]uuid.UUID, error) {
	members, err := t.store.ProjectMembers(ctx, project.ID)
	if err != nil {
		return nil, databaseError(err)
	}
	var ids []uuid.UUID
	for _, member := range members {
		if slices.Contains(member.Roles, "mentor") {
			ids = append(ids, member.ID)
		}
	}
	return ids, nil
}

// askForReview tells the reviewer, or every mentor if there is no reviewer.
func askForReview(task *store.Task, mentors []uuid.UUID) []store.Notice {
	if task.Reviewer != nil {
		mentors = []uuid.UUID{task.Reviewer.ID}
	}
	var notices []store.Notice
	for _, id := range mentors {
		notices = append(notices, store.Notice{MemberID: id, Type: "review_requested"})
	}
	return notices
}

// ---- Checklists ----

// workedOn finds a task that the caller works on: its developer, a mentor or an admin.
func (t *Tracker) workedOn(ctx context.Context, name string) (store.Task, error) {
	_, callerID, err := callerOf(ctx)
	if err != nil {
		return store.Task{}, err
	}
	task, project, can, err := t.findTask(ctx, name)
	if err != nil {
		return task, err
	}
	if !can.manage && (task.Assignee == nil || task.Assignee.ID != callerID) {
		return task, status.Error(codes.PermissionDenied, "only the assigned developer and mentors can change the checklist")
	}
	return task, notArchived(project)
}

func (t *Tracker) AddChecklistItem(
	ctx context.Context, request *trackerv1.AddChecklistItemRequest,
) (*trackerv1.AddChecklistItemResponse, error) {
	task, err := t.workedOn(ctx, request.GetTask())
	if err != nil {
		return nil, err
	}
	text, err := shortText(request.GetText(), "text", maxItemLength)
	if err != nil {
		return nil, err
	}
	if task.ChecklistTotal >= maxChecklistItems {
		return nil, status.Errorf(codes.FailedPrecondition, "a checklist can have at most %d items", maxChecklistItems)
	}
	item, err := t.store.AddChecklistItem(ctx, task.ID, text)
	if err != nil {
		return nil, databaseError(err)
	}
	return &trackerv1.AddChecklistItemResponse{Item: itemToProto(item)}, nil
}

func (t *Tracker) UpdateChecklistItem(
	ctx context.Context, request *trackerv1.UpdateChecklistItemRequest,
) (*trackerv1.UpdateChecklistItemResponse, error) {
	task, err := t.workedOn(ctx, request.GetTask())
	if err != nil {
		return nil, err
	}
	id, err := parseID(request.GetItemId(), "item ID")
	if err != nil {
		return nil, err
	}
	if request.Text != nil {
		text, err := shortText(request.GetText(), "text", maxItemLength)
		if err != nil {
			return nil, err
		}
		request.Text = &text
	}
	item, err := t.store.UpdateChecklistItem(ctx, task.ID, id, request.Text, request.Done)
	if err != nil {
		return nil, planningError(err, "checklist item", "")
	}
	return &trackerv1.UpdateChecklistItemResponse{Item: itemToProto(item)}, nil
}

func (t *Tracker) RemoveChecklistItem(
	ctx context.Context, request *trackerv1.RemoveChecklistItemRequest,
) (*trackerv1.RemoveChecklistItemResponse, error) {
	task, err := t.workedOn(ctx, request.GetTask())
	if err != nil {
		return nil, err
	}
	id, err := parseID(request.GetItemId(), "item ID")
	if err != nil {
		return nil, err
	}
	if err := t.store.RemoveChecklistItem(ctx, task.ID, id); err != nil {
		return nil, planningError(err, "checklist item", "")
	}
	return &trackerv1.RemoveChecklistItemResponse{}, nil
}

// ---- Dependencies ----

// twoTasks finds both tasks of a dependency, if the caller may plan them.
func (t *Tracker) twoTasks(ctx context.Context, name, otherName string) (task, other store.Task, err error) {
	task, project, can, err := t.findTask(ctx, name)
	if err != nil {
		return task, other, err
	}
	if !can.manage {
		return task, other, status.Error(codes.PermissionDenied, "only mentors of this project can link tasks")
	}
	if err := notArchived(project); err != nil {
		return task, other, err
	}
	other, _, _, err = t.findTask(ctx, otherName)
	if err != nil {
		return task, other, err
	}
	if other.ProjectKey != task.ProjectKey {
		return task, other, status.Error(codes.InvalidArgument, "both tasks must be in the same project")
	}
	return task, other, nil
}

func (t *Tracker) AddBlocker(
	ctx context.Context, request *trackerv1.AddBlockerRequest,
) (*trackerv1.AddBlockerResponse, error) {
	_, callerID, err := callerOf(ctx)
	if err != nil {
		return nil, err
	}
	task, blocker, err := t.twoTasks(ctx, request.GetTask(), request.GetBlockedBy())
	if err != nil {
		return nil, err
	}
	t.rememberCaller(ctx, callerID)
	err = t.store.AddBlocker(ctx, task, blocker, callerID, blockerChange("blocker_added", blocker))
	if errors.Is(err, store.ErrCycle) {
		return nil, status.Errorf(codes.FailedPrecondition, "%s already waits for %s", keyOf(blocker), keyOf(task))
	}
	if err != nil {
		return nil, databaseError(err)
	}
	return &trackerv1.AddBlockerResponse{}, nil
}

func (t *Tracker) RemoveBlocker(
	ctx context.Context, request *trackerv1.RemoveBlockerRequest,
) (*trackerv1.RemoveBlockerResponse, error) {
	_, callerID, err := callerOf(ctx)
	if err != nil {
		return nil, err
	}
	task, blocker, err := t.twoTasks(ctx, request.GetTask(), request.GetBlockedBy())
	if err != nil {
		return nil, err
	}
	t.rememberCaller(ctx, callerID)
	err = t.store.RemoveBlocker(ctx, task, blocker, callerID, blockerChange("blocker_removed", blocker))
	if err != nil {
		return nil, planningError(err, "link between these tasks", "")
	}
	return &trackerv1.RemoveBlockerResponse{}, nil
}

func blockerChange(kind string, blocker store.Task) store.Change {
	return store.Change{Type: kind, Data: map[string]string{"task": keyOf(blocker)}}
}

// ---- Small helpers ----

func keyOf(task store.Task) string { return fmt.Sprintf("%s-%d", task.ProjectKey, task.Number) }

// shortText trims a text and checks its length.
func shortText(text, name string, limit int) (string, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return "", status.Errorf(codes.InvalidArgument, "%s is required", name)
	}
	if utf8.RuneCountInString(text) > limit {
		return "", status.Errorf(codes.InvalidArgument, "%s can have at most %d letters", name, limit)
	}
	return text, nil
}

func checkDate(text string) error {
	if text == "" {
		return nil
	}
	if _, err := time.Parse(time.DateOnly, text); err != nil {
		return status.Error(codes.InvalidArgument, "write the date as YYYY-MM-DD")
	}
	return nil
}

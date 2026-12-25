// Package progress turns finished work into points, levels, streaks and badges.
// It has no database and no clock, so the rules are easy to read and to test.
//
// The rules want good work, not much clicking:
//   - only work that another person approved counts
//   - bigger tasks earn more, and the mentor decides how big a task is
//   - streaks count weeks, not days, so a free day costs nothing
package progress

import (
	"math"
	"time"
)

const (
	pointsPerSize  = 10 // for each point of a task's estimate
	usualSize      = 2  // for tasks without an estimate
	firstTryPoints = 5
	onTimePoints   = 5
	reviewPoints   = 5

	weeksShown = 12
	recentMax  = 20
	dateFormat = "2006-01-02"
)

var levelNames = []string{
	"Spark", "Ember", "Apprentice", "Striker", "Smith",
	"Toolmaker", "Artisan", "Bladesmith", "Master", "Grandmaster",
}

// Task is a finished task of the member.
type Task struct {
	Key         string
	Title       string
	Type        string
	Estimate    int32
	DueDate     string // YYYY-MM-DD, or empty
	ApprovedAt  time.Time
	SubmittedAt *time.Time
	FirstTry    bool // approved without changes requested
	Unblocked   bool // another task was waiting for it
}

// OnTime looks at when the work was handed in, so a slow review costs nothing.
func (t Task) OnTime(zone *time.Location) bool {
	handedIn := t.ApprovedAt
	if t.SubmittedAt != nil {
		handedIn = *t.SubmittedAt
	}
	return t.DueDate != "" && handedIn.In(zone).Format(dateFormat) <= t.DueDate
}

// Points is what a finished task earns.
func (t Task) Points(zone *time.Location) int {
	size := int(t.Estimate)
	if size == 0 {
		size = usualSize
	}
	points := size * pointsPerSize
	if t.FirstTry {
		points += firstTryPoints
	}
	if t.OnTime(zone) {
		points += onTimePoints
	}
	return points
}

// Week is what happened from one Monday to the next.
type Week struct {
	StartsOn string
	Points   int
	Tasks    int
}

// Badge is a goal with a name.
type Badge struct {
	Code, Name, Description string
	Progress, Goal          int
}

// Progress is everything the progress page shows.
type Progress struct {
	Points             int
	Level              int
	LevelName          string
	LevelFrom, LevelTo int
	Streak, BestStreak int
	Weeks              []Week
	Badges             []Badge
	Recent             []Task
}

// Of counts everything for one member. The tasks must be newest first.
func Of(tasks []Task, reviews []time.Time, now time.Time, zone *time.Location) Progress {
	var p Progress
	byWeek := map[string]*Week{}
	add := func(at time.Time, points, tasks int) {
		monday := weekOf(at, zone)
		if byWeek[monday] == nil {
			byWeek[monday] = &Week{StartsOn: monday}
		}
		byWeek[monday].Points += points
		byWeek[monday].Tasks += tasks
		p.Points += points
	}

	var firstTry, onTime, bugs, docs, unblocked int
	for _, task := range tasks {
		add(task.ApprovedAt, task.Points(zone), 1)
		firstTry += count(task.FirstTry)
		onTime += count(task.OnTime(zone))
		bugs += count(task.Type == "bug")
		docs += count(task.Type == "docs")
		unblocked += count(task.Unblocked)
	}
	for _, at := range reviews {
		add(at, reviewPoints, 0)
	}

	p.Level = levelFor(p.Points)
	p.LevelName = levelNames[min(p.Level, len(levelNames))-1]
	p.LevelFrom, p.LevelTo = levelStart(p.Level), levelStart(p.Level+1)
	p.Streak, p.BestStreak = streaks(byWeek, now, zone)
	p.Weeks = lastWeeks(byWeek, weeksShown, now, zone)
	p.Recent = tasks[:min(len(tasks), recentMax)]
	p.Badges = []Badge{
		{"first_strike", "First strike", "Finish your first task", len(tasks), 1},
		{"clean_cast", "Clean cast", "Get 5 tasks approved on the first try", firstTry, 5},
		{"right_on_time", "Right on time", "Hand in 5 tasks by their due date", onTime, 5},
		{"rust_remover", "Rust remover", "Fix 5 bugs", bugs, 5},
		{"scribe", "Scribe", "Finish 3 docs tasks", docs, 3},
		{"gate_opener", "Gate opener", "Finish 3 tasks that others were waiting for", unblocked, 3},
		{"steady_flame", "Steady flame", "Finish or review something 4 weeks in a row", p.BestStreak, 4},
		{"sharp_eye", "Sharp eye", "Review 10 tasks", len(reviews), 10},
	}
	for i := range p.Badges {
		p.Badges[i].Progress = min(p.Badges[i].Progress, p.Badges[i].Goal)
	}
	return p
}

// Team counts a project's finished tasks for each of the last weeks, and sets a
// goal for this week: a bit more than usual.
func Team(finished []time.Time, weeks int, now time.Time, zone *time.Location) ([]Week, int) {
	byWeek := map[string]*Week{}
	for _, at := range finished {
		monday := weekOf(at, zone)
		if byWeek[monday] == nil {
			byWeek[monday] = &Week{StartsOn: monday}
		}
		byWeek[monday].Tasks++
	}
	result := lastWeeks(byWeek, weeks, now, zone)
	const usualWeeks = 4
	sum := 0
	for _, week := range result[len(result)-1-usualWeeks : len(result)-1] {
		sum += week.Tasks
	}
	goal := int(math.Ceil(float64(sum)/usualWeeks)) + 1
	return result, goal
}

// levelStart is how many points a level needs: 0, 50, 150, 300, 500, 750 ...
// Each level takes 50 points more than the one before.
func levelStart(level int) int { return 25 * level * (level - 1) }

func levelFor(points int) int {
	level := 1
	for points >= levelStart(level+1) {
		level++
	}
	return level
}

// weekOf returns the Monday of a moment's week.
func weekOf(at time.Time, zone *time.Location) string {
	day := at.In(zone)
	sinceMonday := (int(day.Weekday()) + 6) % 7
	return day.AddDate(0, 0, -sinceMonday).Format(dateFormat)
}

func weekBefore(monday string) string {
	day, _ := time.Parse(dateFormat, monday) // our own format, so it cannot fail
	return day.AddDate(0, 0, -7).Format(dateFormat)
}

func lastWeeks(byWeek map[string]*Week, count int, now time.Time, zone *time.Location) []Week {
	weeks := make([]Week, count)
	monday := weekOf(now, zone)
	for i := count - 1; i >= 0; i-- {
		weeks[i] = Week{StartsOn: monday}
		if week := byWeek[monday]; week != nil {
			weeks[i] = *week
		}
		monday = weekBefore(monday)
	}
	return weeks
}

// streaks returns the streak that is still going, and the longest one ever.
func streaks(byWeek map[string]*Week, now time.Time, zone *time.Location) (current, best int) {
	lengthUntil := func(monday string) int {
		length := 0
		for byWeek[monday] != nil {
			length++
			monday = weekBefore(monday)
		}
		return length
	}
	for monday := range byWeek {
		best = max(best, lengthUntil(monday))
	}
	thisWeek := weekOf(now, zone)
	if byWeek[thisWeek] == nil { // there is still time this week
		return lengthUntil(weekBefore(thisWeek)), best
	}
	return lengthUntil(thisWeek), best
}

func count(yes bool) int {
	if yes {
		return 1
	}
	return 0
}

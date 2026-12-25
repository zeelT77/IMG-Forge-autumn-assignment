package progress

import (
	"testing"
	"time"
)

var zone = time.FixedZone("IST", 5*3600+1800)

func at(text string) time.Time {
	t, err := time.ParseInLocation("2006-01-02 15:04", text, zone)
	if err != nil {
		panic(err)
	}
	return t
}

func TestPoints(t *testing.T) {
	late := at("2026-12-11 00:10")
	inTime := at("2026-12-10 23:50") // 18:20 in UTC, still the 10th at home
	for name, test := range map[string]struct {
		task Task
		want int
	}{
		"no estimate":               {Task{ApprovedAt: late}, 20},
		"big":                       {Task{ApprovedAt: late, Estimate: 8}, 80},
		"first try":                 {Task{ApprovedAt: late, Estimate: 1, FirstTry: true}, 15},
		"late":                      {Task{ApprovedAt: late, DueDate: "2026-12-10"}, 20},
		"slow review costs nothing": {Task{ApprovedAt: late, SubmittedAt: &inTime, DueDate: "2026-12-10"}, 25},
	} {
		if got := test.task.Points(zone); got != test.want {
			t.Errorf("%s: got %d, want %d", name, got, test.want)
		}
	}
}

func TestLevels(t *testing.T) {
	for points, want := range map[int]int{0: 1, 49: 1, 50: 2, 149: 2, 150: 3, 300: 4, 100000: 63} {
		if got := levelFor(points); got != want {
			t.Errorf("%d points: got level %d, want %d", points, got, want)
		}
	}
	if p := Of(nil, make([]time.Time, 20000), at("2026-12-25 10:00"), zone); p.LevelName != "Grandmaster" {
		t.Errorf("got %q", p.LevelName)
	}
}

func TestStreaks(t *testing.T) {
	task := func(day string) Task { return Task{ApprovedAt: at(day + " 12:00")} }
	// Friday 25 December 2026. Its week starts on Monday the 21st.
	now := at("2026-12-25 10:00")
	for name, test := range map[string]struct {
		days          []string
		current, best int
	}{
		"nothing yet":                      {nil, 0, 0},
		"this week":                        {[]string{"2026-12-21"}, 1, 1},
		"not yet this week":                {[]string{"2026-12-20", "2026-12-07"}, 2, 2},
		"a week without work ends it":      {[]string{"2026-12-10", "2026-12-03", "2026-11-25"}, 0, 3},
		"two tasks in a week count as one": {[]string{"2026-12-25", "2026-12-22"}, 1, 1},
	} {
		var tasks []Task
		for _, day := range test.days {
			tasks = append(tasks, task(day))
		}
		p := Of(tasks, nil, now, zone)
		if p.Streak != test.current || p.BestStreak != test.best {
			t.Errorf("%s: got %d and %d, want %d and %d", name, p.Streak, p.BestStreak, test.current, test.best)
		}
	}
	// Reviewing keeps a mentor's streak going.
	if p := Of(nil, []time.Time{at("2026-12-22 09:00")}, now, zone); p.Streak != 1 || p.Points != 5 {
		t.Errorf("reviews: got %+v", p)
	}
}

func TestBadgesStopAtTheirGoal(t *testing.T) {
	tasks := make([]Task, 7)
	for i := range tasks {
		tasks[i] = Task{ApprovedAt: at("2026-12-22 12:00"), Type: "bug", FirstTry: i < 2}
	}
	got := map[string][2]int{}
	for _, badge := range Of(tasks, nil, at("2026-12-25 10:00"), zone).Badges {
		got[badge.Code] = [2]int{badge.Progress, badge.Goal}
	}
	for code, want := range map[string][2]int{
		"first_strike": {1, 1}, "rust_remover": {5, 5}, "clean_cast": {2, 5}, "scribe": {0, 3},
	} {
		if got[code] != want {
			t.Errorf("%s: got %v, want %v", code, got[code], want)
		}
	}
}

func TestTeamGoal(t *testing.T) {
	now := at("2026-12-25 10:00")
	weeks, goal := Team(nil, 8, now, zone)
	if len(weeks) != 8 || weeks[7].StartsOn != "2026-12-21" || goal != 1 {
		t.Errorf("new project: got %v, goal %d", weeks, goal)
	}
	finished := []time.Time{
		at("2026-12-23 10:00"), // this week does not change the goal
		at("2026-12-15 10:00"), at("2026-12-16 10:00"), at("2026-12-08 10:00"), at("2026-12-01 10:00"), at("2026-11-25 10:00"),
		at("2026-11-04 10:00"), // too long ago
	}
	weeks, goal = Team(finished, 8, now, zone)
	if weeks[7].Tasks != 1 || weeks[6].Tasks != 2 || goal != 3 { // 5 in 4 weeks, rounded up, and one more
		t.Errorf("got %v, goal %d", weeks, goal)
	}
}

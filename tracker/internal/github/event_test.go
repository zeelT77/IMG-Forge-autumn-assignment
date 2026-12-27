package github

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"slices"
	"testing"

	"forge/tracker/internal/store"
)

func TestSignature(t *testing.T) {
	// The example from GitHub's documentation.
	const signature = "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17"
	secret, body := "It's a Secret to Everybody", []byte("Hello, World!")
	if !SignedBy(secret, signature, body) {
		t.Error("the right signature was refused")
	}
	empty := hmac.New(sha256.New, nil)
	empty.Write(body)
	for name, wrong := range map[string]bool{
		"other body":   SignedBy(secret, signature, []byte("Hello, World?")),
		"other secret": SignedBy("guess", signature, body),
		"no signature": SignedBy(secret, "", body),
		"not hex":      SignedBy(secret, "sha256=zz", body),
		"no secret":    SignedBy("", "sha256="+hex.EncodeToString(empty.Sum(nil)), body),
	} {
		if wrong {
			t.Errorf("%s: was accepted", name)
		}
	}
}

func TestTaskNames(t *testing.T) {
	for text, want := range map[string][]store.TaskName{
		"chk-142-dark-mode":      {{ProjectKey: "CHK", Number: 142}},
		"feature/CHK-7":          {{ProjectKey: "CHK", Number: 7}},
		"meera/nb2-9_fix":        {{ProjectKey: "NB2", Number: 9}},
		"[CHK-1] and CHK-2":      {{ProjectKey: "CHK", Number: 1}, {ProjectKey: "CHK", Number: 2}},
		"CHK-12a":                nil,
		"dark-mode":              nil,
		"chk142":                 nil,
		"CHK-99999999999999999":  nil,
		"verylongproject-12 now": nil,
	} {
		if got := TaskNames(text); !slices.Equal(got, want) {
			t.Errorf("%q: got %v, want %v", text, got, want)
		}
	}
}

func TestStates(t *testing.T) {
	for body, want := range map[string]string{
		`{"state":"open","draft":true}`:    "draft",
		`{"state":"open"}`:                 "open",
		`{"state":"closed","merged":true}`: "merged",
		`{"state":"closed"}`:               "closed",
	} {
		event, err := Parse("pull_request", fmt.Appendf(nil, `{"pull_request":%s}`, body))
		if err != nil || event.PullRequest.State != want {
			t.Errorf("%s: got %+v, %v, want %s", body, event.PullRequest, err, want)
		}
	}
	for body, want := range map[string]string{
		`{"status":"queued"}`:                              "running",
		`{"status":"completed","conclusion":"success"}`:    "passed",
		`{"status":"completed","conclusion":"timed_out"}`:  "failed",
		`{"status":"completed","conclusion":"cancelled"}`:  "cancelled",
		`{"status":"completed","conclusion":"something?"}`: "failed",
	} {
		event, err := Parse("workflow_run", fmt.Appendf(nil, `{"workflow_run":%s}`, body))
		if err != nil || event.Check.State != want {
			t.Errorf("%s: got %+v, %v, want %s", body, event.Check, err, want)
		}
	}
}

func TestOtherMessagesAreIgnored(t *testing.T) {
	for name, body := range map[string]string{
		"ping":                `{"zen":"Keep it logically awesome."}`,
		"star":                `{"action":"created"}`,
		"pull_request":        `{}`,
		"pull_request_review": `{"action":"submitted","pull_request":{"number":1},"review":{"state":"commented","body":""}}`,
	} {
		if event, err := Parse(name, []byte(body)); err != nil || event != (Event{}) {
			t.Errorf("%s: got %+v, %v", name, event, err)
		}
	}
	if _, err := Parse("pull_request", []byte("payload=%7B%7D")); err == nil {
		t.Error("a body that is not JSON was accepted")
	}
}

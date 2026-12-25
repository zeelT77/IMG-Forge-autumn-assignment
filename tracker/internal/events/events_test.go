package events

import (
	"context"
	"errors"
	"testing"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/anypb"

	eventsv1 "forge/tracker/gen/forge/events/v1"
	identityv1 "forge/tracker/gen/forge/identity/v1"
)

func message(t *testing.T, payload proto.Message) []byte {
	t.Helper()
	inside, err := anypb.New(payload)
	if err != nil {
		t.Fatal(err)
	}
	body, err := proto.Marshal(&eventsv1.EventEnvelope{Type: "member.updated", Payload: inside})
	if err != nil {
		t.Fatal(err)
	}
	return body
}

func TestHandle(t *testing.T) {
	var saved []string
	save := func(_ context.Context, m *identityv1.Member) error {
		saved = append(saved, m.GetDisplayName())
		return nil
	}
	good := message(t, &eventsv1.MemberChanged{Member: &identityv1.Member{DisplayName: "Ravi Kumar"}})
	if err := handle(t.Context(), good, save); err != nil || len(saved) != 1 || saved[0] != "Ravi Kumar" {
		t.Errorf("got %v, %v", saved, err)
	}
	for name, body := range map[string][]byte{
		"not protobuf":   []byte("hello"),
		"another event":  message(t, &identityv1.Member{}),
		"without member": message(t, &eventsv1.MemberChanged{}),
	} {
		if err := handle(t.Context(), body, save); !errors.Is(err, errUnreadable) {
			t.Errorf("%s: got %v", name, err)
		}
	}
	if len(saved) != 1 {
		t.Errorf("saved %v", saved)
	}

	// A database problem is different: the event must come back later.
	down := errors.New("database is down")
	err := handle(t.Context(), good, func(context.Context, *identityv1.Member) error { return down })
	if !errors.Is(err, down) || errors.Is(err, errUnreadable) {
		t.Errorf("got %v", err)
	}
}

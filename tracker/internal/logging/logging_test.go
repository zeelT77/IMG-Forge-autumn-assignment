package logging

import (
	"context"
	"testing"

	"google.golang.org/grpc"
	"google.golang.org/grpc/metadata"
)

func TestForwardPassesTheIDOn(t *testing.T) {
	for _, id := range []string{"abc", ""} {
		ctx := context.Background()
		if id != "" {
			ctx = metadata.NewIncomingContext(ctx, metadata.Pairs(CorrelationHeader, id))
		}
		var sent []string
		invoke := func(ctx context.Context, _ string, _, _ any, _ *grpc.ClientConn, _ ...grpc.CallOption) error {
			md, _ := metadata.FromOutgoingContext(ctx)
			sent = md.Get(CorrelationHeader)
			return nil
		}
		if err := Forward(ctx, "", nil, nil, nil, invoke); err != nil {
			t.Fatal(err)
		}
		if id == "" && len(sent) != 0 || id != "" && (len(sent) != 1 || sent[0] != id) {
			t.Errorf("id %q: sent %v", id, sent)
		}
	}
}

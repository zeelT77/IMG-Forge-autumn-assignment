package service

import (
	"context"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	trackerv1 "forge/tracker/gen/forge/tracker/v1"
	"forge/tracker/internal/github"
)

// ReceiveGithubEvent has no caller. The signature proves that it is GitHub.
func (t *Tracker) ReceiveGithubEvent(
	ctx context.Context, request *trackerv1.ReceiveGithubEventRequest,
) (*trackerv1.ReceiveGithubEventResponse, error) {
	if t.GithubSecret == "" {
		return nil, status.Error(codes.FailedPrecondition, "the GitHub App is not set up yet")
	}
	if !github.SignedBy(t.GithubSecret, request.GetSignature(), request.GetBody()) {
		return nil, status.Error(codes.Unauthenticated, "this was not signed by GitHub")
	}
	if request.GetDeliveryId() == "" {
		return nil, status.Error(codes.InvalidArgument, "there is no delivery ID")
	}
	event, err := github.Parse(request.GetEvent(), request.GetBody())
	if err != nil {
		return nil, status.Error(codes.InvalidArgument, "cannot read this event")
	}
	switch id := request.GetDeliveryId(); {
	case event.PullRequest != nil:
		pr := *event.PullRequest
		// The branch comes first: a title is easier to change by accident.
		err = t.store.SavePullRequest(ctx, id, pr, github.TaskNames(pr.Branch, pr.Title))
	case event.Check != nil:
		err = t.store.SaveCheck(ctx, id, *event.Check)
	case event.Review != nil:
		err = t.store.SaveReview(ctx, id, *event.Review)
	}
	if err != nil {
		return nil, databaseError(err)
	}
	return &trackerv1.ReceiveGithubEventResponse{}, nil
}

// Package auth finds out who is calling, by checking the token from Identity.
package auth

import (
	"context"
	"crypto"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"

	"github.com/golang-jwt/jwt/v5"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"

	identityv1 "forge/tracker/gen/forge/identity/v1"
	trackerv1 "forge/tracker/gen/forge/tracker/v1"
)

const issuer = "forge-identity"

// Caller is the member behind a request.
type Caller struct {
	MemberID string
	IsAdmin  bool
	IsBot    bool // bots may suggest, but never assign or approve
	// Scopes limit a token that came from a personal access token. It is nil
	// for a normal login, which may do everything the member may do.
	Scopes *[]string
}

// methodScopes says which scope each rpc needs. A scoped token cannot use an
// rpc that is missing here, so new rpcs are safe by default.
var methodScopes = map[string]string{
	trackerv1.TrackerService_ListProjects_FullMethodName:       "tasks:read",
	trackerv1.TrackerService_GetProject_FullMethodName:         "tasks:read",
	trackerv1.TrackerService_ListProjectMembers_FullMethodName: "tasks:read",
	trackerv1.TrackerService_GetTask_FullMethodName:            "tasks:read",
	trackerv1.TrackerService_ListTasks_FullMethodName:          "tasks:read",
	trackerv1.TrackerService_ListMyTasks_FullMethodName:        "tasks:read",
	trackerv1.TrackerService_SearchTasks_FullMethodName:        "tasks:read",
	trackerv1.TrackerService_CreateTask_FullMethodName:         "tasks:write",
	trackerv1.TrackerService_UpdateTask_FullMethodName:         "tasks:write",
	trackerv1.TrackerService_SubmitForReview_FullMethodName:    "tasks:write",
	trackerv1.TrackerService_HandoffTask_FullMethodName:        "tasks:write",
	trackerv1.TrackerService_AddComment_FullMethodName:         "tasks:write",
}

// agentScope is only for our own AI agents. Identity gives it to nobody else.
const agentScope = "agent"

// agentMethods is all that an agent can do: read, comment, and write down what it
// did. So even an AI that was tricked cannot change, assign or approve a task.
var agentMethods = map[string]bool{
	trackerv1.TrackerService_ListProjects_FullMethodName:        true,
	trackerv1.TrackerService_GetProject_FullMethodName:          true,
	trackerv1.TrackerService_GetTask_FullMethodName:             true,
	trackerv1.TrackerService_ListTasks_FullMethodName:           true,
	trackerv1.TrackerService_ListProjectActivity_FullMethodName: true,
	trackerv1.TrackerService_AddComment_FullMethodName:          true,
	trackerv1.TrackerService_StartAgentRun_FullMethodName:       true,
	trackerv1.TrackerService_FinishAgentRun_FullMethodName:      true,
	trackerv1.TrackerService_ListAgentRuns_FullMethodName:       true,
}

// withoutToken lists the rpcs that do not come from a member. They must prove in
// another way who sent them.
var withoutToken = map[string]bool{
	trackerv1.TrackerService_ReceiveGithubEvent_FullMethodName: true, // signed by GitHub
}

func (c Caller) mayCall(method string) bool {
	if c.Scopes == nil {
		return true
	}
	if c.IsAgent() {
		return agentMethods[method]
	}
	scope, ok := methodScopes[method]
	return ok && slices.Contains(*c.Scopes, scope)
}

// IsAgent is true for our own AI agents.
func (c Caller) IsAgent() bool {
	return c.IsBot && c.Scopes != nil && slices.Contains(*c.Scopes, agentScope)
}

type callerKey struct{}

// WithCaller stores the caller in the request's context.
func WithCaller(ctx context.Context, caller Caller) context.Context {
	return context.WithValue(ctx, callerKey{}, caller)
}

// FromContext returns the caller that the interceptor stored.
func FromContext(ctx context.Context) (Caller, bool) {
	caller, ok := ctx.Value(callerKey{}).(Caller)
	return caller, ok
}

// Verifier checks tokens with Identity's public keys. It asks Identity for a key
// only the first time it sees one, so Tracker keeps working if Identity stops.
type Verifier struct {
	identity identityv1.IdentityServiceClient

	mu   sync.Mutex
	keys map[string]crypto.PublicKey // key ID -> public key
}

// NewVerifier makes a Verifier that has no keys yet.
func NewVerifier(identity identityv1.IdentityServiceClient) *Verifier {
	return &Verifier{identity: identity, keys: map[string]crypto.PublicKey{}}
}

var errIdentityDown = errors.New("cannot get signing keys from Identity")

// Verify checks the signature, issuer and expiry of a token.
func (v *Verifier) Verify(ctx context.Context, token string) (Caller, error) {
	var claims struct {
		Kind   string    `json:"kind"`
		Roles  []string  `json:"roles"`
		Scopes *[]string `json:"scopes"`
		jwt.RegisteredClaims
	}
	findKey := func(t *jwt.Token) (any, error) {
		keyID, _ := t.Header["kid"].(string)
		return v.key(ctx, keyID)
	}
	_, err := jwt.ParseWithClaims(token, &claims, findKey,
		jwt.WithValidMethods([]string{"EdDSA"}),
		jwt.WithIssuer(issuer),
		jwt.WithExpirationRequired(),
	)
	if err != nil {
		return Caller{}, err
	}
	if claims.Subject == "" {
		return Caller{}, errors.New("token has no subject")
	}

	// Anything that is not clearly a person counts as a bot.
	caller := Caller{MemberID: claims.Subject, IsBot: claims.Kind != "human", Scopes: claims.Scopes}
	for _, role := range claims.Roles {
		if role == "admin" {
			caller.IsAdmin = true
		}
	}
	return caller, nil
}

func (v *Verifier) key(ctx context.Context, keyID string) (crypto.PublicKey, error) {
	v.mu.Lock()
	defer v.mu.Unlock()

	if key, ok := v.keys[keyID]; ok {
		return key, nil
	}
	response, err := v.identity.GetSigningKeys(ctx, &identityv1.GetSigningKeysRequest{})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", errIdentityDown, err)
	}
	for _, key := range response.GetKeys() {
		public, err := jwt.ParseEdPublicKeyFromPEM([]byte(key.GetPublicKeyPem()))
		if err != nil {
			return nil, fmt.Errorf("bad public key %s: %w", key.GetKeyId(), err)
		}
		v.keys[key.GetKeyId()] = public
	}
	if key, ok := v.keys[keyID]; ok {
		return key, nil
	}
	return nil, errors.New("token was signed with an unknown key")
}

// Interceptor runs before every rpc and stops requests without a valid token.
// Only the rpcs in withoutToken need none.
func (v *Verifier) Interceptor(
	ctx context.Context, request any, info *grpc.UnaryServerInfo, next grpc.UnaryHandler,
) (any, error) {
	if withoutToken[info.FullMethod] {
		return next(ctx, request)
	}
	md, _ := metadata.FromIncomingContext(ctx)
	values := md.Get("authorization")
	if len(values) == 0 {
		return nil, status.Error(codes.Unauthenticated, "no access token")
	}
	token, ok := strings.CutPrefix(values[0], "Bearer ")
	if !ok {
		return nil, status.Error(codes.Unauthenticated, "authorization must be: Bearer <token>")
	}

	caller, err := v.Verify(ctx, token)
	switch {
	case errors.Is(err, errIdentityDown):
		return nil, status.Error(codes.Unavailable, errIdentityDown.Error())
	case errors.Is(err, jwt.ErrTokenExpired):
		return nil, status.Error(codes.Unauthenticated, "access token has expired")
	case err != nil:
		return nil, status.Error(codes.Unauthenticated, "invalid access token")
	}
	if !caller.mayCall(info.FullMethod) {
		return nil, status.Error(codes.PermissionDenied, "this personal access token does not allow that")
	}
	return next(WithCaller(ctx, caller), request)
}

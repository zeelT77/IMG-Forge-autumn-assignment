// Package auth finds out who is calling, by checking the token from Identity.
package auth

import (
	"context"
	"crypto"
	"errors"
	"fmt"
	"strings"
	"sync"

	"github.com/golang-jwt/jwt/v5"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"

	identityv1 "forge/tracker/gen/forge/identity/v1"
)

const issuer = "forge-identity"

// Caller is the member behind a request.
type Caller struct {
	MemberID string
	IsAdmin  bool
	IsBot    bool // bots may suggest, but never assign or approve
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
		Kind  string   `json:"kind"`
		Roles []string `json:"roles"`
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
	caller := Caller{MemberID: claims.Subject, IsBot: claims.Kind != "human"}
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
func (v *Verifier) Interceptor(
	ctx context.Context, request any, _ *grpc.UnaryServerInfo, next grpc.UnaryHandler,
) (any, error) {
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
	return next(WithCaller(ctx, caller), request)
}

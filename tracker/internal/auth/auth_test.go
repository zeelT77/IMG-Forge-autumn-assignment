package auth

import (
	"context"
	"crypto/ed25519"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"

	identityv1 "forge/tracker/gen/forge/identity/v1"
	trackerv1 "forge/tracker/gen/forge/tracker/v1"
)

// fakeIdentity hands out one public key and counts how often it is asked.
type fakeIdentity struct {
	identityv1.IdentityServiceClient
	publicPEM string
	calls     int
	down      bool
}

func (f *fakeIdentity) GetSigningKeys(
	context.Context, *identityv1.GetSigningKeysRequest, ...grpc.CallOption,
) (*identityv1.GetSigningKeysResponse, error) {
	f.calls++
	if f.down {
		return nil, errors.New("connection refused")
	}
	return &identityv1.GetSigningKeysResponse{Keys: []*identityv1.SigningKey{
		{KeyId: "key-1", Algorithm: "EdDSA", PublicKeyPem: f.publicPEM},
	}}, nil
}

func setup(t *testing.T) (*fakeIdentity, ed25519.PrivateKey) {
	t.Helper()
	public, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKIXPublicKey(public)
	if err != nil {
		t.Fatal(err)
	}
	block := pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der})
	return &fakeIdentity{publicPEM: string(block)}, private
}

func sign(t *testing.T, key ed25519.PrivateKey, change func(jwt.MapClaims)) string {
	t.Helper()
	claims := jwt.MapClaims{
		"iss": "forge-identity", "sub": "asha", "kind": "human", "roles": []string{"admin"},
		"exp": time.Now().Add(time.Hour).Unix(),
	}
	if change != nil {
		change(claims)
	}
	token := jwt.NewWithClaims(jwt.SigningMethodEdDSA, claims)
	token.Header["kid"] = "key-1"
	text, err := token.SignedString(key)
	if err != nil {
		t.Fatal(err)
	}
	return text
}

func call(v *Verifier, authorization string) (Caller, codes.Code) {
	return callMethod(v, authorization, trackerv1.TrackerService_ListTasks_FullMethodName)
}

func callMethod(v *Verifier, authorization, method string) (Caller, codes.Code) {
	ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs("authorization", authorization))
	var caller Caller
	_, err := v.Interceptor(ctx, nil, &grpc.UnaryServerInfo{FullMethod: method}, func(ctx context.Context, _ any) (any, error) {
		caller, _ = FromContext(ctx)
		return nil, nil
	})
	return caller, status.Code(err)
}

func TestValidTokenWorksAfterIdentityStops(t *testing.T) {
	identity, key := setup(t)
	verifier := NewVerifier(identity)
	token := "Bearer " + sign(t, key, nil)

	caller, code := call(verifier, token)
	if code != codes.OK || caller != (Caller{MemberID: "asha", IsAdmin: true}) {
		t.Fatalf("got %+v, %v", caller, code)
	}
	identity.down = true
	if _, code := call(verifier, token); code != codes.OK {
		t.Fatalf("with Identity down: got %v", code)
	}
	if identity.calls != 1 {
		t.Errorf("asked for keys %d times, want 1", identity.calls)
	}
}

func TestBadTokensAreRejected(t *testing.T) {
	identity, key := setup(t)
	_, otherKey := setup(t)
	unsigned, err := jwt.NewWithClaims(jwt.SigningMethodNone, jwt.MapClaims{
		"iss": "forge-identity", "sub": "asha", "exp": time.Now().Add(time.Hour).Unix(),
	}).SignedString(jwt.UnsafeAllowNoneSignatureType)
	if err != nil {
		t.Fatal(err)
	}

	for name, authorization := range map[string]string{
		"empty":        "",
		"not bearer":   sign(t, key, nil),
		"garbage":      "Bearer abc",
		"unsigned":     "Bearer " + unsigned,
		"foreign key":  "Bearer " + sign(t, otherKey, nil),
		"expired":      "Bearer " + sign(t, key, func(c jwt.MapClaims) { c["exp"] = time.Now().Add(-time.Minute).Unix() }),
		"no expiry":    "Bearer " + sign(t, key, func(c jwt.MapClaims) { delete(c, "exp") }),
		"wrong issuer": "Bearer " + sign(t, key, func(c jwt.MapClaims) { c["iss"] = "someone-else" }),
		"no subject":   "Bearer " + sign(t, key, func(c jwt.MapClaims) { delete(c, "sub") }),
	} {
		if _, code := call(NewVerifier(identity), authorization); code != codes.Unauthenticated {
			t.Errorf("%s: got %v, want Unauthenticated", name, code)
		}
	}
}

func TestScopesLimitWhatATokenMayCall(t *testing.T) {
	identity, key := setup(t)
	verifier := NewVerifier(identity)
	const (
		read    = trackerv1.TrackerService_GetTask_FullMethodName
		write   = trackerv1.TrackerService_CreateTask_FullMethodName
		approve = trackerv1.TrackerService_ApproveTask_FullMethodName
	)
	for name, test := range map[string]struct {
		scopes  any
		allowed []string
	}{
		"login":      {nil, []string{read, write, approve}},
		"read":       {[]string{"tasks:read"}, []string{read}},
		"write":      {[]string{"tasks:write"}, []string{write}},
		"both":       {[]string{"tasks:read", "tasks:write"}, []string{read, write}},
		"empty list": {[]string{}, nil},
	} {
		token := sign(t, key, func(c jwt.MapClaims) {
			if test.scopes != nil {
				c["scopes"] = test.scopes
			}
		})
		for _, method := range []string{read, write, approve} {
			want := codes.PermissionDenied
			if slices.Contains(test.allowed, method) {
				want = codes.OK
			}
			if _, code := callMethod(verifier, "Bearer "+token, method); code != want {
				t.Errorf("%s token, %s: got %v, want %v", name, method, code, want)
			}
		}
	}
}

// The scope alone is not enough, and it opens only what agentMethods lists.
func TestAgents(t *testing.T) {
	identity, key := setup(t)
	verifier := NewVerifier(identity)
	for _, test := range []struct {
		kind, method string
		want         codes.Code
	}{
		{"bot", trackerv1.TrackerService_AddComment_FullMethodName, codes.OK},
		{"bot", trackerv1.TrackerService_StartAgentRun_FullMethodName, codes.OK},
		{"bot", trackerv1.TrackerService_UpdateTask_FullMethodName, codes.PermissionDenied},
		{"bot", trackerv1.TrackerService_ApproveTask_FullMethodName, codes.PermissionDenied},
		{"human", trackerv1.TrackerService_AddComment_FullMethodName, codes.PermissionDenied},
	} {
		token := sign(t, key, func(c jwt.MapClaims) { c["kind"], c["scopes"] = test.kind, []string{"agent"} })
		if _, code := callMethod(verifier, "Bearer "+token, test.method); code != test.want {
			t.Errorf("%s, %s: got %v, want %v", test.kind, test.method, code, test.want)
		}
	}
}

func TestOnlyHumanTokensAreHuman(t *testing.T) {
	identity, key := setup(t)
	for kind, wantBot := range map[string]bool{"human": false, "bot": true, "": true} {
		token := sign(t, key, func(c jwt.MapClaims) { c["kind"] = kind })
		if caller, _ := call(NewVerifier(identity), "Bearer "+token); caller.IsBot != wantBot {
			t.Errorf("kind %q: IsBot = %v, want %v", kind, caller.IsBot, wantBot)
		}
	}
}

func TestIdentityDownBeforeFirstKey(t *testing.T) {
	identity, key := setup(t)
	identity.down = true
	if _, code := call(NewVerifier(identity), "Bearer "+sign(t, key, nil)); code != codes.Unavailable {
		t.Errorf("got %v, want Unavailable", code)
	}
}

// Package logging writes one line for every rpc, so that one click can be
// followed through all the services by its correlation ID.
package logging

import (
	"context"
	"log/slog"
	"path"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

// CorrelationHeader carries the ID from service to service.
const CorrelationHeader = "x-correlation-id"

// CorrelationID returns the ID that came with a request, or "".
func CorrelationID(ctx context.Context) string {
	md, _ := metadata.FromIncomingContext(ctx)
	if values := md.Get(CorrelationHeader); len(values) > 0 {
		return values[0]
	}
	return ""
}

// Interceptor logs each rpc after it has been answered.
func Interceptor(
	ctx context.Context, request any, info *grpc.UnaryServerInfo, next grpc.UnaryHandler,
) (any, error) {
	start := time.Now()
	response, err := next(ctx, request)
	slog.Info(path.Base(info.FullMethod),
		"code", status.Code(err).String(),
		"ms", time.Since(start).Milliseconds(),
		"correlation_id", CorrelationID(ctx))
	return response, err
}

// Forward passes the ID on when Tracker itself calls another service.
func Forward(
	ctx context.Context, method string, request, reply any, conn *grpc.ClientConn,
	invoke grpc.UnaryInvoker, options ...grpc.CallOption,
) error {
	if id := CorrelationID(ctx); id != "" {
		ctx = metadata.AppendToOutgoingContext(ctx, CorrelationHeader, id)
	}
	return invoke(ctx, method, request, reply, conn, options...)
}

// Tracker's server. Run it from tracker/:  go run ./cmd/tracker
package main

import (
	"cmp"
	"context"
	"log/slog"
	"net"
	"os"
	"os/signal"
	"syscall"
	"time"
	_ "time/tzdata" // Windows has no list of time zones

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"

	identityv1 "forge/tracker/gen/forge/identity/v1"
	trackerv1 "forge/tracker/gen/forge/tracker/v1"
	"forge/tracker/internal/auth"
	"forge/tracker/internal/events"
	"forge/tracker/internal/github"
	"forge/tracker/internal/logging"
	"forge/tracker/internal/service"
	"forge/tracker/internal/store"
)

func main() {
	if err := run(); err != nil {
		slog.Error("tracker stopped", "error", err)
		os.Exit(1)
	}
}

func run() error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	// Days and weeks start at midnight in this time zone.
	zone, err := time.LoadLocation(cmp.Or(os.Getenv("FORGE_TIME_ZONE"), "Asia/Kolkata"))
	if err != nil {
		return err
	}

	// 1. Connect to our own database.
	config, err := store.Config()
	if err != nil {
		return err
	}
	db, err := store.Open(ctx, config)
	if err != nil {
		return err
	}
	defer db.Close()
	slog.Info("connected to the tracker database")

	// 2. Prepare to call Identity. It connects when it is first needed.
	identityAddr := cmp.Or(os.Getenv("IDENTITY_TARGET"), "127.0.0.1:50051")
	conn, err := grpc.NewClient(identityAddr,
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithUnaryInterceptor(logging.Forward))
	if err != nil {
		return err
	}
	defer conn.Close()
	identity := identityv1.NewIdentityServiceClient(conn)

	// 3. Start answering. Before every rpc, the interceptors log it and check the token.
	addr := cmp.Or(os.Getenv("TRACKER_ADDR"), "127.0.0.1:50052")
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	server := grpc.NewServer(grpc.ChainUnaryInterceptor(
		logging.Interceptor, auth.NewVerifier(identity).Interceptor))
	tracker := service.New(db, identity, zone)
	tracker.GithubSecret = os.Getenv("GITHUB_WEBHOOK_SECRET")
	trackerv1.RegisterTrackerServiceServer(server, tracker)

	// 4. Next to that, listen for members who changed their name or left.
	rabbitmq, err := events.Address()
	if err != nil {
		return err
	}
	go events.Listen(ctx, rabbitmq, tracker.SaveMember)
	go events.Publish(ctx, rabbitmq, db) // and tell others about tasks

	// 5. And tell GitHub when the work on a pull request is ready for review.
	app, err := github.NewApp()
	if err != nil {
		return err
	}
	if app == nil || tracker.GithubSecret == "" {
		slog.Info("GitHub is not connected, run: go run ./cmd/github-setup")
	} else {
		go app.Work(ctx, db)
	}

	go func() {
		<-ctx.Done()
		server.GracefulStop()
	}()
	slog.Info("tracker listening", "addr", addr)
	return server.Serve(listener)
}

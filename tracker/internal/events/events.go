// Package events listens to what other services say on RabbitMQ.
//
// Tracker keeps a small copy of each member's name and photo. When someone
// changes theirs in Identity, the event updates our copy.
package events

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/url"
	"os"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"
	"google.golang.org/protobuf/proto"

	eventsv1 "forge/tracker/gen/forge/events/v1"
	identityv1 "forge/tracker/gen/forge/identity/v1"
)

const (
	exchange = "forge.events" // every Forge event goes here
	queue    = "tracker.members"
	wanted   = "member.*"
	pause    = 5 * time.Second
)

// SaveMember stores a member's newest details.
type SaveMember func(context.Context, *identityv1.Member) error

// Address says where RabbitMQ is and how to log in. Call it after store.Config,
// which reads deploy/.env.
func Address() (string, error) {
	password := os.Getenv("RABBITMQ_PASSWORD")
	if password == "" {
		return "", errors.New("RABBITMQ_PASSWORD is not set: run from tracker/ and check deploy/.env")
	}
	address := url.URL{
		Scheme: "amqp",
		User:   url.UserPassword(cmp.Or(os.Getenv("RABBITMQ_USER"), "forge"), password),
		Host: net.JoinHostPort(
			cmp.Or(os.Getenv("RABBITMQ_HOST"), "127.0.0.1"), cmp.Or(os.Getenv("RABBITMQ_PORT"), "5672")),
		Path: "/",
	}
	return address.String(), nil
}

// Listen handles events until ctx ends. If RabbitMQ is down it keeps trying.
// Nothing is lost meanwhile: the queue holds the messages until we are back.
func Listen(ctx context.Context, address string, save SaveMember) {
	for ctx.Err() == nil {
		if err := listenUntilError(ctx, address, save); err != nil && ctx.Err() == nil {
			slog.Warn("cannot receive events now, trying again soon", "error", err)
		}
		select {
		case <-ctx.Done():
		case <-time.After(pause):
		}
	}
}

func listenUntilError(ctx context.Context, address string, save SaveMember) error {
	conn, err := amqp.Dial(address)
	if err != nil {
		return err
	}
	defer conn.Close()
	channel, err := conn.Channel()
	if err != nil {
		return err
	}

	// Both sides declare the exchange, so it does not matter who starts first.
	if err := channel.ExchangeDeclare(exchange, "topic", true, false, false, false, nil); err != nil {
		return err
	}
	if _, err := channel.QueueDeclare(queue, true, false, false, false, nil); err != nil {
		return err
	}
	if err := channel.QueueBind(queue, wanted, exchange, false, nil); err != nil {
		return err
	}
	if err := channel.Qos(20, 0, false); err != nil {
		return err
	}
	messages, err := channel.Consume(queue, "", false, false, false, false, nil)
	if err != nil {
		return err
	}
	slog.Info("listening to RabbitMQ", "queue", queue)

	for {
		select {
		case <-ctx.Done():
			return nil
		case message, ok := <-messages:
			if !ok {
				return errors.New("the connection was closed")
			}
			err := handle(ctx, message.Body, save)
			switch {
			case errors.Is(err, errUnreadable):
				// Trying again cannot help, and it would block the ones behind it.
				slog.Error("dropped an event", "type", message.RoutingKey, "error", err)
				err = message.Ack(false)
			case err != nil:
				// Probably our database. Put it back and take a break.
				_ = message.Nack(false, true)
			default:
				err = message.Ack(false)
			}
			if err != nil {
				return err
			}
		}
	}
}

var errUnreadable = errors.New("cannot read the event")

// handle is safe to run twice for one event, or in the wrong order: SaveMember
// ignores a member whose version is not newer.
func handle(ctx context.Context, body []byte, save SaveMember) error {
	var envelope eventsv1.EventEnvelope
	if err := proto.Unmarshal(body, &envelope); err != nil {
		return fmt.Errorf("%w: %v", errUnreadable, err)
	}
	var changed eventsv1.MemberChanged
	if err := envelope.GetPayload().UnmarshalTo(&changed); err != nil {
		return fmt.Errorf("%w: %v", errUnreadable, err)
	}
	if changed.GetMember() == nil {
		return fmt.Errorf("%w: it has no member", errUnreadable)
	}
	if err := save(ctx, changed.GetMember()); err != nil {
		return err
	}
	slog.Info("member updated", "member_id", changed.GetMember().GetMemberId(),
		"correlation_id", envelope.GetCorrelationId())
	return nil
}

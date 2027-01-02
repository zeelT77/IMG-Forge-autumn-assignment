package events

import (
	"context"
	"errors"
	"log/slog"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"

	"forge/tracker/internal/store"
)

// Publish sends what waits in the outbox, until ctx ends. While RabbitMQ is down,
// the events simply wait longer.
func Publish(ctx context.Context, address string, db *store.Store) {
	for ctx.Err() == nil {
		if err := publishUntilError(ctx, address, db); err != nil && ctx.Err() == nil {
			slog.Warn("cannot send events now, trying again soon", "error", err)
		}
		select {
		case <-ctx.Done():
		case <-time.After(pause):
		}
	}
}

func publishUntilError(ctx context.Context, address string, db *store.Store) error {
	conn, err := amqp.Dial(address)
	if err != nil {
		return err
	}
	defer conn.Close()
	channel, err := conn.Channel()
	if err != nil {
		return err
	}
	// With confirms, RabbitMQ answers when it has really stored a message.
	if err := channel.Confirm(false); err != nil {
		return err
	}
	if err := channel.ExchangeDeclare(exchange, "topic", true, false, false, false, nil); err != nil {
		return err
	}
	for {
		waiting, err := db.WaitingEvents(ctx)
		if err != nil {
			return err
		}
		for _, event := range waiting {
			confirmation, err := channel.PublishWithDeferredConfirmWithContext(ctx, exchange, event.Type,
				false, false, amqp.Publishing{
					DeliveryMode:  amqp.Persistent, // survives a restart of RabbitMQ
					ContentType:   "application/x-protobuf",
					CorrelationId: event.CorrelationID,
					Body:          event.Message,
				})
			if err != nil {
				return err
			}
			if ok, err := confirmation.WaitContext(ctx); err != nil || !ok {
				return errors.Join(err, errors.New("RabbitMQ did not accept the message"))
			}
			// If we stop right here, the event is sent again later. Every event has
			// an ID, so a consumer can notice that.
			if err := db.EventSent(ctx, event.Position); err != nil {
				return err
			}
			slog.Info("sent "+event.Type, "correlation_id", event.CorrelationID)
		}
		if conn.IsClosed() {
			return errors.New("the connection was closed")
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(time.Second):
		}
	}
}

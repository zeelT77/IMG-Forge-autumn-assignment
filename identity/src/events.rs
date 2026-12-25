//! Telling the other services about changes, through RabbitMQ.
//!
//! This is the "outbox" pattern. Saving a change and sending a message cannot
//! happen in one step, so first we save both in our own database, in one
//! transaction. Then `publish_forever` sends what is waiting. If RabbitMQ is
//! down, the messages simply wait longer.

use std::{env, error::Error, time::Duration};

use lapin::{
    BasicProperties, Channel, Connection, ConnectionProperties, ExchangeKind,
    options::{BasicPublishOptions, ConfirmSelectOptions, ExchangeDeclareOptions},
    types::FieldTable,
    uri::{AMQPAuthority, AMQPUri, AMQPUserInfo},
};
use prost::Message;
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use crate::proto::{EventEnvelope, Member, MemberChanged, MemberStatus};

/// Every Forge event goes to this exchange. The routing key is the event type,
/// so each service picks what it needs, e.g. "member.*".
const EXCHANGE: &str = "forge.events";
/// Two delivery modes exist. This one also survives a restart of RabbitMQ.
const PERSISTENT: u8 = 2;

/// Saves "this member changed" next to the change itself. Pass the same
/// transaction that made the change.
pub async fn member_changed(
    transaction: &mut PgConnection,
    member: &Member,
    correlation_id: &str,
) -> Result<(), sqlx::Error> {
    let event_type = match member.status() {
        MemberStatus::Active => "member.updated",
        _ => "member.deactivated",
    };
    let payload = MemberChanged {
        member: Some(member.clone()),
    };
    let event_id = Uuid::new_v4();
    let envelope = EventEnvelope {
        event_id: event_id.to_string(),
        r#type: event_type.to_string(),
        schema_version: 1,
        occurred_at: Some(std::time::SystemTime::now().into()),
        correlation_id: correlation_id.to_string(),
        payload: Some(prost_types::Any {
            type_url: "type.googleapis.com/forge.events.v1.MemberChanged".to_string(),
            value: payload.encode_to_vec(),
        }),
    };
    sqlx::query(
        "INSERT INTO outbox_events (event_id, type, correlation_id, message)
         VALUES ($1, $2, $3, $4)",
    )
    .bind(event_id)
    .bind(event_type)
    .bind(correlation_id)
    .bind(envelope.encode_to_vec())
    .execute(transaction)
    .await?;
    Ok(())
}

/// Where RabbitMQ is and how to log in. The password comes from deploy/.env,
/// like the one for the database.
pub fn rabbitmq_address() -> Result<AMQPUri, Box<dyn Error>> {
    let password = env::var("RABBITMQ_PASSWORD")
        .map_err(|_| "RABBITMQ_PASSWORD is not set: run from identity/ and check deploy/.env")?;
    Ok(AMQPUri {
        authority: AMQPAuthority {
            userinfo: AMQPUserInfo {
                username: env::var("RABBITMQ_USER").unwrap_or_else(|_| "forge".to_string()),
                password,
            },
            host: env::var("RABBITMQ_HOST").unwrap_or_else(|_| "127.0.0.1".to_string()),
            port: env::var("RABBITMQ_PORT")
                .unwrap_or_else(|_| "5672".to_string())
                .parse()?,
        },
        vhost: "/".to_string(),
        ..AMQPUri::default()
    })
}

/// Sends waiting events until the program stops. When something fails, it tries
/// again after a few seconds.
pub async fn publish_forever(pool: PgPool, address: AMQPUri) {
    loop {
        if let Err(error) = publish_until_error(&pool, &address).await {
            tracing::warn!("cannot send events now, trying again soon: {error}");
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}

async fn publish_until_error(pool: &PgPool, address: &AMQPUri) -> Result<(), Box<dyn Error>> {
    let connection =
        Connection::connect_uri(address.clone(), ConnectionProperties::default()).await?;
    let channel = connection.create_channel().await?;
    // With confirms, RabbitMQ answers when it has really stored a message.
    channel
        .confirm_select(ConfirmSelectOptions::default())
        .await?;
    channel
        .exchange_declare(
            EXCHANGE.into(),
            ExchangeKind::Topic,
            ExchangeDeclareOptions {
                durable: true,
                ..Default::default()
            },
            FieldTable::default(),
        )
        .await?;
    tracing::info!("connected to RabbitMQ");

    loop {
        publish_waiting(pool, &channel).await?;
        // Also notices when RabbitMQ stops while there is nothing to send.
        if !connection.status().connected() {
            return Err("the connection was closed".into());
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

async fn publish_waiting(pool: &PgPool, channel: &Channel) -> Result<(), Box<dyn Error>> {
    let waiting: Vec<(i64, String, String, Vec<u8>)> = sqlx::query_as(
        "SELECT position, type, correlation_id, message
         FROM outbox_events WHERE published_at IS NULL ORDER BY position LIMIT 100",
    )
    .fetch_all(pool)
    .await?;

    for (position, event_type, correlation_id, message) in waiting {
        let confirmation = channel
            .basic_publish(
                EXCHANGE.into(),
                event_type.as_str().into(),
                BasicPublishOptions::default(),
                &message,
                BasicProperties::default()
                    .with_delivery_mode(PERSISTENT)
                    .with_content_type("application/x-protobuf".into())
                    .with_correlation_id(correlation_id.as_str().into()),
            )
            .await?
            .await?;
        if confirmation.is_nack() {
            return Err("RabbitMQ did not accept the message".into());
        }
        // If we stop right here, the event is sent again later. Consumers can
        // handle that, because each member carries a version number.
        sqlx::query("UPDATE outbox_events SET published_at = now() WHERE position = $1")
            .bind(position)
            .execute(pool)
            .await?;
        tracing::info!(correlation_id, "sent {event_type}");
    }
    Ok(())
}

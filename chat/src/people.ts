// Names and photos. Identity owns them, so Chat keeps them only in memory and
// never in its database. An event from Identity brings each change.

import { randomUUID } from "node:crypto";

import { fromBinary } from "@bufbuild/protobuf";
import { anyUnpack } from "@bufbuild/protobuf/wkt";
import { connect } from "amqplib";
import type { Logger } from "pino";

import { EventEnvelopeSchema } from "../gen/forge/events/v1/envelope_pb.js";
import { MemberChangedSchema } from "../gen/forge/events/v1/member_events_pb.js";
import { type Member, MemberStatus } from "../gen/forge/identity/v1/member_pb.js";
import type { rabbitConfig } from "./config.ts";
import { isDown, type Services } from "./services.ts";

export interface Person {
  id: string;
  /** Empty if Identity did not answer yet. */
  name: string;
  avatarUrl: string | null;
  hasLeft: boolean;
}

const EXCHANGE = "forge.events";
const PAUSE = 5_000;

export class People {
  /** Called when we learn something new about a person. */
  onChange: (person: Person) => void = () => {};
  #identity: Services["identity"];
  #log: Logger;
  #known = new Map<string, Person & { version: bigint }>();
  #missing = new Set<string>();
  #timer: NodeJS.Timeout | undefined;

  constructor(identity: Services["identity"], log: Logger) {
    this.#identity = identity;
    this.#log = log;
  }

  /** Never fails because Identity is down. Then the name is empty, and comes later. */
  async get(ids: Iterable<string>): Promise<Person[]> {
    const wanted = [...new Set(ids)];
    const unknown = wanted.filter((id) => !this.#known.has(id));
    if (unknown.length) {
      try {
        await this.#load(unknown);
      } catch (error) {
        if (!isDown(error)) throw error;
        for (const id of unknown) this.#missing.add(id);
        this.#tryAgainSoon();
      }
    }
    return wanted.map((id) => this.#show(id));
  }

  /** Whether Identity knows this person. Needs an answer if we have not seen them yet. */
  async exists(id: string): Promise<boolean> {
    if (!this.#known.has(id)) await this.#load([id]);
    return this.#known.has(id);
  }

  save(member: Member): void {
    const old = this.#known.get(member.memberId);
    if (old && old.version >= member.version) return; // an old event, or the same one twice
    this.#known.set(member.memberId, {
      id: member.memberId,
      name: member.displayName,
      avatarUrl: member.avatarUrl || null,
      hasLeft: member.status !== MemberStatus.ACTIVE,
      version: member.version,
    });
    this.onChange(this.#show(member.memberId));
  }

  /** Listens until the signal ends. Events that we miss while RabbitMQ is away do
   *  not matter, because after every start we ask for everyone again. */
  async listen(config: ReturnType<typeof rabbitConfig>, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        await this.#listenUntilError(config, signal);
      } catch (error) {
        if (!signal.aborted) this.#log.warn({ error: String(error) }, "cannot receive events now, trying again soon");
      }
      if (!signal.aborted) await new Promise((resolve) => setTimeout(resolve, PAUSE).unref());
    }
  }

  async #listenUntilError(config: ReturnType<typeof rabbitConfig>, signal: AbortSignal): Promise<void> {
    const connection = await connect(config);
    const ended = new Promise<void>((resolve) => connection.once("close", resolve));
    connection.on("error", () => {}); // "close" follows
    const stop = () => void connection.close().catch(() => {});
    signal.addEventListener("abort", stop, { once: true });
    try {
      const channel = await connection.createChannel();
      await channel.assertExchange(EXCHANGE, "topic", { durable: true });
      // Our own mailbox. It disappears together with this connection.
      const { queue } = await channel.assertQueue(`chat.members.${randomUUID()}`, { exclusive: true, durable: false });
      await channel.bindQueue(queue, EXCHANGE, "member.*");
      await channel.consume(queue, (message) => message && this.#handle(message.content), { noAck: true });
      this.#log.info("listening to RabbitMQ");
      for (const id of this.#known.keys()) this.#missing.add(id);
      if (this.#missing.size) await this.#loadMissing();
      await ended;
    } finally {
      signal.removeEventListener("abort", stop);
      stop();
    }
  }

  #handle(content: Buffer): void {
    try {
      const envelope = fromBinary(EventEnvelopeSchema, content);
      const changed = envelope.payload && anyUnpack(envelope.payload, MemberChangedSchema);
      if (!changed?.member) throw new Error("it has no member");
      this.save(changed.member);
      this.#log.info({ member_id: changed.member.memberId, correlation_id: envelope.correlationId }, "member updated");
    } catch (error) {
      this.#log.error({ error: String(error) }, "dropped an event");
    }
  }

  async #load(ids: string[]): Promise<void> {
    const { members } = await this.#identity.batchGetMembers({ memberIds: ids });
    for (const id of ids) this.#missing.delete(id);
    for (const member of members) this.save(member);
  }

  async #loadMissing(): Promise<void> {
    try {
      await this.#load([...this.#missing]);
    } catch {
      this.#tryAgainSoon();
    }
  }

  #tryAgainSoon(): void {
    this.#timer ??= setTimeout(() => {
      this.#timer = undefined;
      void this.#loadMissing();
    }, PAUSE).unref();
  }

  #show(id: string): Person {
    const known = this.#known.get(id);
    if (!known) return { id, name: "", avatarUrl: null, hasLeft: false };
    const { version: _, ...person } = known;
    return person;
  }
}

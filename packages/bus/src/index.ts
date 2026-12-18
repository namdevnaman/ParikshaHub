import amqp from "amqplib";
import type { ChannelModel, ConfirmChannel, ConsumeMessage } from "amqplib";
import { env, getLogger, type EventEnvelope } from "@ph/core";

const EXCHANGE = "pariksha.events";
const RETRY_DELAYS = [1_000, 5_000, 30_000, 120_000, 300_000];
const MAX_ATTEMPTS = RETRY_DELAYS.length;

export interface ConsumedEvent {
  envelope: EventEnvelope;
  message: ConsumeMessage;
  attempt: number;
}

export interface ConsumedJob {
  payload: Record<string, unknown>;
  message: ConsumeMessage;
  attempt: number;
}

type Handler<T> = (input: T) => Promise<void>;

interface Registration {
  queue: string;
  bindings?: string[];
  handler: Handler<any>;
  prefetch: number;
  label: string;
}

export class Bus {
  private connection: ChannelModel | null = null;
  private channel: ConfirmChannel | null = null;
  private connecting: Promise<void> | null = null;
  private closing = false;
  private registrations: Registration[] = [];
  private readonly logger;
  private reconnectTimer: NodeJS.Timeout | null = null;

  constructor(private readonly service: string) {
    this.logger = getLogger(`bus:${service}`);
  }

  async connect(): Promise<void> {
    if (this.channel) return;
    if (this.connecting) return this.connecting;
    this.connecting = this.doConnect().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async doConnect(): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        const connection = await amqp.connect(env().RABBITMQ_URL);
        connection.on("error", (err) => this.logger.warn({ err }, "broker connection error"));
        connection.on("close", () => {
          if (this.closing) return;
          this.logger.warn("broker connection closed; reconnecting");
          this.connection = null;
          this.channel = null;
          this.scheduleReconnect();
        });
        const channel = await connection.createConfirmChannel();
        await channel.assertExchange(EXCHANGE, "topic", { durable: true });
        await channel.prefetch(20);
        this.connection = connection;
        this.channel = channel;
        for (const reg of this.registrations) {
          await this.startConsumer(reg);
        }
        this.logger.info({ attempt }, "broker connected");
        return;
      } catch (err) {
        const wait = Math.min(1_000 * attempt, 15_000);
        this.logger.warn({ err, attempt, wait }, "broker connect failed; retrying");
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.closing) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect().catch((err) => this.logger.error({ err }, "reconnect failed"));
    }, 2_000);
  }

  private async assertRetryQueues(queue: string): Promise<void> {
    const ch = this.requireChannel();
    await ch.assertQueue(`${queue}.dlq`, { durable: true });
    for (let i = 0; i < RETRY_DELAYS.length; i++) {
      const retry = `${queue}.retry.${i + 1}`;
      await ch.assertQueue(retry, {
        durable: true,
        arguments: {
          "x-message-ttl": RETRY_DELAYS[i],
          "x-dead-letter-exchange": "",
          "x-dead-letter-routing-key": queue,
        },
      });
    }
  }

  private requireChannel(): ConfirmChannel {
    if (!this.channel) throw new Error("Broker channel is not ready");
    return this.channel;
  }

  async publishEvent(event: EventEnvelope): Promise<void> {
    await this.connect();
    const ch = this.requireChannel();
    const body = Buffer.from(JSON.stringify(event));
    await new Promise<void>((resolve, reject) => {
      ch.publish(
        EXCHANGE,
        event.type,
        body,
        {
          persistent: true,
          messageId: event.id,
          correlationId: event.correlationId,
          contentType: "application/json",
          type: event.type,
          timestamp: Date.now(),
          headers: { version: event.version, producer: event.producer },
        },
        (err) => (err ? reject(err) : resolve()),
      );
    });
  }

  async publishJob(
    queue: string,
    payload: Record<string, unknown>,
    options: { correlationId?: string; messageId?: string; priority?: "HIGH" | "BULK" } = {},
  ): Promise<void> {
    await this.connect();
    const ch = this.requireChannel();
    await ch.assertQueue(queue, { durable: true });
    const body = Buffer.from(JSON.stringify(payload));
    await new Promise<void>((resolve, reject) => {
      ch.sendToQueue(
        queue,
        body,
        {
          persistent: true,
          messageId: options.messageId,
          correlationId: options.correlationId,
          contentType: "application/json",
          headers: { priority: options.priority || "BULK" },
        },
        (err) => (err ? reject(err) : resolve()),
      );
    });
  }

  async consumeEvents(
    serviceQueue: string,
    bindings: string[],
    handler: Handler<ConsumedEvent>,
    prefetch = 10,
  ): Promise<void> {
    const reg: Registration = {
      queue: serviceQueue,
      bindings,
      handler,
      prefetch,
      label: `events:${serviceQueue}`,
    };
    this.registrations.push(reg);
    if (this.channel) await this.startConsumer(reg);
  }

  async consumeJobs(
    queue: string,
    handler: Handler<ConsumedJob>,
    prefetch = 5,
  ): Promise<void> {
    const reg: Registration = {
      queue,
      handler,
      prefetch,
      label: `jobs:${queue}`,
    };
    this.registrations.push(reg);
    if (this.channel) await this.startConsumer(reg);
  }

  private async startConsumer(reg: Registration): Promise<void> {
    const ch = this.requireChannel();
    await this.assertRetryQueues(reg.queue);
    if (reg.bindings) {
      await ch.assertQueue(reg.queue, { durable: true });
      for (const binding of reg.bindings) {
        await ch.bindQueue(reg.queue, EXCHANGE, binding);
      }
    } else {
      await ch.assertQueue(reg.queue, { durable: true });
    }
    await ch.prefetch(reg.prefetch);
    await ch.consume(reg.queue, (message) => {
      if (!message) return;
      this.dispatch(reg, message).catch((err) =>
        this.logger.error({ err, queue: reg.queue }, "dispatch failed"),
      );
    });
    this.logger.info({ queue: reg.queue, bindings: reg.bindings }, "consumer started");
  }

  private async dispatch(reg: Registration, message: ConsumeMessage): Promise<void> {
    const attempt = Number(message.properties.headers?.["x-attempt"] || 0);
    try {
      const raw = message.content.toString("utf8");
      const parsed = JSON.parse(raw);
      if (reg.bindings) {
        const envelope = parsed as EventEnvelope;
        if (!envelope.id || !envelope.type || !envelope.payload) {
          throw new Error("Malformed event envelope");
        }
        await reg.handler({ envelope, message, attempt });
      } else {
        await reg.handler({ payload: parsed, message, attempt });
      }
      this.requireChannel().ack(message);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        { queue: reg.queue, attempt, error },
        "consumer failed; scheduling retry",
      );
      this.requireChannel().ack(message);
      await this.retryOrDeadLetter(reg.queue, message, attempt + 1, error);
    }
  }

  private async retryOrDeadLetter(
    queue: string,
    message: ConsumeMessage,
    attempt: number,
    error: string,
  ): Promise<void> {
    const ch = this.requireChannel();
    if (attempt > MAX_ATTEMPTS) {
      await new Promise<void>((resolve, reject) => {
        ch.sendToQueue(
          `${queue}.dlq`,
          message.content,
          {
            persistent: true,
            messageId: message.properties.messageId,
            correlationId: message.properties.correlationId,
            contentType: message.properties.contentType,
            headers: {
              ...message.properties.headers,
              "x-attempt": attempt,
              "x-last-error": error,
              "x-original-queue": queue,
            },
          },
          (err) => (err ? reject(err) : resolve()),
        );
      });
      return;
    }
    const retryQueue = `${queue}.retry.${Math.min(attempt, RETRY_DELAYS.length)}`;
    await new Promise<void>((resolve, reject) => {
      ch.sendToQueue(
        retryQueue,
        message.content,
        {
          persistent: true,
          messageId: message.properties.messageId,
          correlationId: message.properties.correlationId,
          contentType: message.properties.contentType,
          headers: {
            ...message.properties.headers,
            "x-attempt": attempt,
            "x-last-error": error,
          },
        },
        (err) => (err ? reject(err) : resolve()),
      );
    });
  }

  async close(): Promise<void> {
    this.closing = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    try {
      await this.channel?.close();
      await this.connection?.close();
    } catch {
      // already closed
    }
    this.channel = null;
    this.connection = null;
  }
}

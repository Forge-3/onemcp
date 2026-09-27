import { hostname } from 'node:os';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';

export interface StreamMessage {
  id: string;
  event: Record<string, unknown> & { type: string };
  deliveries: number;
}

/**
 * At-least-once Redis Streams consumer group: messages are ACKed only after `handle` commits.
 * Stale pending messages are reclaimed (XAUTOCLAIM); poison messages go to `<stream>:dead` after 5 tries.
 */
export class StreamConsumer {
  private running = false;
  private loop: Promise<void> | null = null;
  readonly consumer = `${hostname()}-${process.pid}`;

  constructor(
    private readonly redis: Redis,
    private readonly stream: string,
    private readonly group: string,
    private readonly handle: (batch: StreamMessage[]) => Promise<void>,
    private readonly log: Logger,
    private readonly opts: { blockMs?: number; count?: number } = {},
  ) {}

  async ensureGroup(): Promise<void> {
    try {
      await this.redis.xgroup('CREATE', this.stream, this.group, '0', 'MKSTREAM');
    } catch (e) {
      if (!String((e as Error).message).includes('BUSYGROUP')) throw e;
    }
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loop = this.run();
  }

  async stop(): Promise<void> {
    this.running = false;
    await this.loop?.catch(() => undefined);
  }

  private parse(entries: [string, string[]][], deliveries = 1): StreamMessage[] {
    const out: StreamMessage[] = [];
    for (const [id, fields] of entries) {
      const i = fields.indexOf('event');
      try {
        out.push({
          id,
          event: JSON.parse(fields[i + 1] ?? '{}') as StreamMessage['event'],
          deliveries,
        });
      } catch {
        out.push({ id, event: { type: 'invalid' }, deliveries });
      }
    }
    return out;
  }

  /** Process one batch (used by the loop and by tests). Returns number of messages handled. */
  async tick(): Promise<number> {
    await this.ensureGroup();
    // 1) Reclaim messages stuck with dead consumers (> 30 s idle).
    const claimed = (await this.redis.xautoclaim(
      this.stream,
      this.group,
      this.consumer,
      30_000,
      '0-0',
      'COUNT',
      50,
    )) as [string, [string, string[]][]];
    const reclaimed = this.parse(claimed[1] ?? [], 2);
    // 2) New messages.
    const res = (await this.redis.xreadgroup(
      'GROUP',
      this.group,
      this.consumer,
      'COUNT',
      this.opts.count ?? 200,
      'BLOCK',
      reclaimed.length ? 1 : (this.opts.blockMs ?? 2000),
      'STREAMS',
      this.stream,
      '>',
    )) as [string, [string, string[]][]][] | null;
    const fresh = this.parse(res?.[0]?.[1] ?? []);
    const batch = [...reclaimed, ...fresh];
    if (batch.length === 0) return 0;
    for (const m of reclaimed) {
      const info = (await this.redis.xpending(this.stream, this.group, m.id, m.id, 1)) as [
        string,
        string,
        number,
        number,
      ][];
      m.deliveries = info[0]?.[3] ?? 2;
      if (m.deliveries > 5) {
        await this.redis.xadd(
          `${this.stream}:dead`,
          '*',
          'id',
          m.id,
          'event',
          JSON.stringify(m.event),
        );
        await this.redis.xack(this.stream, this.group, m.id);
        this.log.error(
          { stream: this.stream, id: m.id, type: m.event.type },
          'poison message moved to dead letter stream',
        );
      }
    }
    const live = batch.filter((m) => m.deliveries <= 5);
    await this.handle(live);
    if (live.length) await this.redis.xack(this.stream, this.group, ...live.map((m) => m.id));
    return live.length;
  }

  private async run(): Promise<void> {
    while (this.running) {
      try {
        await this.tick();
      } catch (e) {
        this.log.error({ err: e, stream: this.stream }, 'stream consumer error; retrying');
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }
}

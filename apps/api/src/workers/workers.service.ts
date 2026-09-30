import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { appendAudit, getAccountBalance, withSystem, type Db } from '@onemcp/db';
import {
  billingKeys,
  CHANNELS,
  CONSUMER_GROUPS,
  LUA_RELEASE,
  LUA_REPAIR_WALLET,
  Money,
  SEARCH_RETENTION_DAYS,
  STREAMS,
  type AuditEventMessage,
  type CaptureEvent,
  type ReleaseEvent,
  type ReserveEvent,
  type SearchEventMessage,
  type UsageEventMessage,
} from '@onemcp/shared';
import { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { LedgerService } from '../billing/ledger.service.js';
import { CONFIG, type ApiConfig } from '../config/config.js';
import { DB, LOGGER, REDIS } from '../infra/tokens.js';
import { AlertsService } from './alerts.service.js';
import { InvoicingService } from './invoicing.service.js';
import { StreamConsumer, type StreamMessage } from './stream-consumer.js';

/**
 * Background jobs of the control plane (docs/billing.md):
 * - billing outbox → ledger + Reservation rows, usage/audit/key_used events → Postgres,
 * - sweep of expired reservations (alert), reconciliation Redis ↔ ledger every minute (alert),
 * - low-balance alerts, monthly postpaid invoicing.
 */
@Injectable()
export class WorkersService implements OnApplicationBootstrap, OnApplicationShutdown {
  readonly billing: StreamConsumer;
  readonly events: StreamConsumer;
  private timers: NodeJS.Timeout[] = [];
  private readonly blocking: Redis;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(AlertsService) private readonly alerts: AlertsService,
    @Inject(InvoicingService) private readonly invoicing: InvoicingService,
    @Inject(CONFIG) private readonly cfg: ApiConfig,
    @Inject(LOGGER) private readonly log: Logger,
  ) {
    // XREADGROUP BLOCK needs its own connection.
    this.blocking = new Redis(cfg.REDIS_URL, { maxRetriesPerRequest: null });
    this.billing = new StreamConsumer(
      this.blocking,
      STREAMS.billing,
      CONSUMER_GROUPS.ledger,
      (b) => this.handleBilling(b),
      log,
    );
    this.events = new StreamConsumer(
      this.blocking.duplicate(),
      STREAMS.events,
      CONSUMER_GROUPS.events,
      (b) => this.handleEvents(b),
      log,
    );
  }

  onApplicationBootstrap(): void {
    if (!this.cfg.WORKERS_ENABLED) return;
    this.billing.start();
    this.events.start();
    const every = (ms: number, name: string, fn: () => Promise<unknown>) =>
      this.timers.push(
        setInterval(
          () =>
            void fn().catch((e: unknown) => this.log.error({ err: e, job: name }, 'job failed')),
          ms,
        ),
      );
    every(10_000, 'sweep', () => this.sweepExpired());
    every(60_000, 'reconcile', () => this.reconcile());
    every(3_600_000, 'invoicing', () => this.invoicing.runMonthly());
    every(86_400_000, 'search-retention', () => this.purgeSearchEvents());
    this.log.info('workers started');
  }

  async onApplicationShutdown(): Promise<void> {
    for (const t of this.timers) clearInterval(t);
    await Promise.all([this.billing.stop(), this.events.stop()]);
    this.blocking.disconnect();
  }

  async handleBilling(batch: StreamMessage[]): Promise<void> {
    for (const m of batch) {
      const e = m.event;
      if (e.type === 'reserve') {
        const r = e as unknown as ReserveEvent;
        await withSystem(this.db, 'outbox: reservation held', (tx) =>
          tx.reservation.upsert({
            where: { id: r.reservationId },
            update: {},
            create: {
              id: r.reservationId,
              orgId: r.orgId,
              keyId: r.keyId,
              capabilityId: r.capabilityId,
              idempotencyKey: r.idempotencyKey,
              amountMicros: BigInt(r.amountMicros),
              status: 'held',
              expiresAt: new Date(r.expiresAt),
              createdAt: new Date(r.at),
            },
          }),
        );
      } else if (e.type === 'capture') {
        const c = e as unknown as CaptureEvent;
        await withSystem(this.db, 'outbox: capture → ledger', async (tx) => {
          await this.ledger.postCapture(tx, c);
          if (c.reservationId) {
            await tx.reservation.updateMany({
              where: { id: c.reservationId },
              data: {
                status: 'captured',
                capturedMicros: BigInt(c.totalMicros),
                settledAt: new Date(c.at),
              },
            });
          }
        });
      } else if (e.type === 'release') {
        const r = e as unknown as ReleaseEvent;
        await withSystem(this.db, 'outbox: reservation released', (tx) =>
          tx.reservation.updateMany({
            where: { id: r.reservationId, status: 'held' },
            data: {
              status: r.reason === 'expired' ? 'expired' : 'released',
              settledAt: new Date(r.at),
            },
          }),
        );
      } else {
        this.log.warn({ type: e.type, id: m.id }, 'unknown billing event');
      }
    }
  }

  async handleEvents(batch: StreamMessage[]): Promise<void> {
    const usage = batch
      .filter((m) => m.event.type === 'usage')
      .map((m) => m.event as unknown as UsageEventMessage);
    if (usage.length) {
      await withSystem(this.db, 'events: usage insert', (tx) =>
        tx.usageEvent.createMany({
          skipDuplicates: true,
          data: usage.map((u) => ({
            id: u.id,
            orgId: u.orgId,
            keyId: u.keyId,
            capabilityId: u.capabilityId,
            providerSlug: u.providerSlug,
            status: u.status,
            errorCode: u.errorCode,
            latencyMs: u.latencyMs,
            upstreamLatencyMs: u.upstreamLatencyMs,
            costMicros: BigInt(u.costMicros),
            cached: u.cached,
            credentialMode: u.credentialMode,
            responseBytes: u.responseBytes,
            correlationId: u.correlationId,
            createdAt: new Date(u.at),
          })),
        }),
      );
    }
    const searches = batch
      .filter((m) => m.event.type === 'search')
      .map((m) => m.event as unknown as SearchEventMessage);
    if (searches.length) {
      // Idempotent by event id: a redelivered batch never double counts demand.
      await withSystem(this.db, 'events: search insert', (tx) =>
        tx.searchEvent.createMany({
          skipDuplicates: true,
          data: searches.map((e) => ({
            id: e.id,
            orgId: e.orgId,
            keyId: e.keyId,
            queryNorm: e.queryNorm,
            queryHash: e.queryHash,
            resultCount: e.resultCount,
            results: e.results ?? [],
            topId: e.topId,
            topBm25: e.topBm25,
            topCosine: e.topCosine,
            lexicalHits: e.lexicalHits,
            filtered: e.filtered,
            weak: e.weak,
            latencyMs: e.latencyMs,
            model: e.model,
            createdAt: new Date(e.at),
          })),
        }),
      );
    }
    if (usage.length) await this.attributeClicks(usage.map((u) => u.id));
    for (const m of batch) {
      if (m.event.type === 'audit') {
        const a = m.event as unknown as AuditEventMessage;
        await withSystem(this.db, 'events: audit', (tx) =>
          appendAudit(tx, {
            orgId: a.orgId,
            actor: a.actor,
            action: a.action,
            target: a.target,
            payload: { ...a.payload, streamId: m.id },
            at: new Date(a.at),
          }),
        );
      } else if (m.event.type === 'mcp_tool_changed') {
        await this.onMcpToolChanged(
          m.event as unknown as {
            connector: string;
            capabilityId: string;
            tool: string;
            reason: string;
            manifestHash: string;
          },
        );
      } else if (m.event.type === 'key_used') {
        const k = m.event as unknown as { keyId: string; at: string };
        await withSystem(this.db, 'events: api key lastUsedAt', (tx) =>
          tx.apiKey.updateMany({ where: { id: k.keyId }, data: { lastUsedAt: new Date(k.at) } }),
        );
      }
    }
  }

  /**
   * Search console "clicks" (OMCP-1306): a call counts as a click on the latest search of the same org and
   * key, within 10 minutes, that returned that capability; `position` is its rank in that result list.
   * Runs in the worker (set-based, idempotent by usage id), so the call path pays nothing.
   */
  async attributeClicks(usageIds: string[]): Promise<number> {
    if (!usageIds.length) return 0;
    return withSystem(
      this.db,
      'events: attribute search clicks',
      (tx) =>
        tx.$executeRaw`
        INSERT INTO "SearchClick" ("id", "searchEventId", "orgId", "capabilityId", "position", "createdAt")
        SELECT u."id", s."id", u."orgId", u."capabilityId",
               array_position(s."results", u."capabilityId"), u."createdAt"
        FROM "UsageEvent" u
        JOIN LATERAL (
          SELECT se."id", se."results" FROM "SearchEvent" se
          WHERE se."orgId" = u."orgId"
            AND se."keyId" IS NOT DISTINCT FROM u."keyId"
            AND se."createdAt" <= u."createdAt"
            AND se."createdAt" > u."createdAt" - interval '10 minutes'
            AND u."capabilityId" = ANY (se."results")
          ORDER BY se."createdAt" DESC LIMIT 1
        ) s ON true
        WHERE u."id" = ANY (${usageIds})
        ON CONFLICT ("id") DO NOTHING`,
    );
  }

  /** Retention of agent search events (OMCP-1302): scrubbed text is kept for `SEARCH_RETENTION_DAYS` only. */
  async purgeSearchEvents(days = SEARCH_RETENTION_DAYS): Promise<number> {
    const before = new Date(Date.now() - days * 86_400_000);
    const r = await withSystem(this.db, 'retention: search events', (tx) =>
      tx.searchEvent.deleteMany({ where: { createdAt: { lt: before } } }),
    );
    return r.count;
  }

  /**
   * OMCP-602: an upstream MCP tool no longer matches its pinned hash → unpublish the connector version
   * (status `review`) on every gateway and alert the operator. Re-import + approve restores it.
   */
  async onMcpToolChanged(e: {
    connector: string;
    capabilityId: string;
    tool: string;
    reason: string;
    manifestHash: string;
  }): Promise<void> {
    const changed = await withSystem(this.db, 'mcp rug-pull: unpublish connector', async (tx) => {
      const v = await tx.connectorVersion.findFirst({
        where: { manifestHash: e.manifestHash, status: 'published' },
        include: { connector: true },
      });
      if (!v) return false;
      await tx.connectorVersion.update({
        where: { id: v.id },
        data: {
          status: 'review',
          reviewNotes: `Upstream tool "${e.tool}": ${e.reason} (auto-blocked ${new Date().toISOString()})`,
        },
      });
      if (v.connector.currentVersionId === v.id)
        await tx.connector.update({
          where: { id: v.connectorId },
          data: { currentVersionId: null },
        });
      await appendAudit(tx, {
        orgId: null,
        actor: 'system',
        action: 'catalog.version.auto_review',
        target: `${e.connector}@${v.version}`,
        payload: { tool: e.tool, reason: e.reason },
      });
      return true;
    });
    if (!changed) return;
    await this.redis.publish(
      CHANNELS.catalogChanged,
      JSON.stringify({ connector: e.connector, reason: 'mcp_tool_changed' }),
    );
    await this.alerts.send(
      'mcp_tool_changed',
      `Connector ${e.connector}: tool "${e.tool}" ${e.reason}; unpublished pending review`,
      { connector: e.connector },
    );
  }

  /** Release reservations whose TTL passed without capture/release (gateway crash, timeout). */
  async sweepExpired(now = Date.now()): Promise<number> {
    const members = await this.redis.zrangebyscore(
      billingKeys.expiryIndex,
      0,
      now,
      'LIMIT',
      0,
      200,
    );
    let released = 0;
    for (const member of members) {
      const [orgId, id] = member.split('|') as [string, string];
      const ev: ReleaseEvent = {
        type: 'release',
        reservationId: id,
        orgId,
        reason: 'expired',
        at: new Date().toISOString(),
      };
      const r = await this.redis.eval(
        LUA_RELEASE,
        4,
        billingKeys.balance(orgId),
        billingKeys.reservation(orgId, id),
        billingKeys.expiryIndex,
        STREAMS.billing,
        member,
        JSON.stringify(ev),
      );
      if (r === 1) {
        released++;
        this.log.warn(
          { orgId, reservationId: id },
          'ALERT reservation expired without capture/release, released',
        );
      }
    }
    if (released)
      await this.alerts.send(
        'reservation_expired',
        `${released} reservation(s) expired and were released`,
        { released },
      );
    return released;
  }

  /**
   * Compare the Redis mirror with the ledger. Only when the billing outbox is fully drained (otherwise the
   * difference is just in-flight captures). Mismatch → alert (no automatic correction).
   */
  async reconcile(): Promise<{
    checked: number;
    mismatches: number;
    repaired?: number;
    skipped?: string;
  }> {
    const groups = (await this.redis
      .xinfo('GROUPS', STREAMS.billing)
      .catch(() => [])) as unknown[][];
    const g = groups
      .map((row) =>
        Object.fromEntries(
          Array.from({ length: row.length / 2 }, (_, i) => [row[i * 2], row[i * 2 + 1]]),
        ),
      )
      .find((x) => x.name === CONSUMER_GROUPS.ledger);
    if (
      g &&
      (Number(g.pending) > 0 || (g.lag !== undefined && g.lag !== null && Number(g.lag) > 0))
    ) {
      return { checked: 0, mismatches: 0, skipped: 'outbox not drained' };
    }
    const orgs = await withSystem(this.db, 'reconcile: orgs', (tx) =>
      tx.org.findMany({
        select: {
          id: true,
          billingMode: true,
          policy: { select: { lowBalanceAlertMicros: true } },
        },
      }),
    );
    let checked = 0;
    let mismatches = 0;
    let repaired = 0;
    for (const org of orgs) {
      const bal = await this.redis.hmget(billingKeys.balance(org.id), 'wallet', 'held');
      if (bal[0] === null) continue;
      checked++;
      const account = org.billingMode === 'postpaid' ? 'receivable' : 'wallet';
      const ledger = await withSystem(this.db, 'reconcile: ledger balance', (tx) =>
        getAccountBalance(tx, org.id, account),
      );
      const redisWallet = BigInt(bal[0] ?? '0');
      if (redisWallet === ledger) {
        await this.redis.del(billingKeys.reconcileSuspect(org.id));
      } else {
        mismatches++;
        // A single mismatch can be a capture that landed between the outbox check and the reads. The same
        // mismatch on two consecutive runs (outbox drained both times) is real: repair the mirror towards the
        // ledger, which is the truth, with a compare-and-set so a concurrent change is never overwritten.
        const signature = `${redisWallet}:${ledger}`;
        const suspect = billingKeys.reconcileSuspect(org.id);
        if ((await this.redis.get(suspect)) === signature) {
          const done = await this.redis.eval(
            LUA_REPAIR_WALLET,
            1,
            billingKeys.balance(org.id),
            redisWallet.toString(),
            ledger.toString(),
          );
          if (done === 1) {
            repaired++;
            await this.redis.del(suspect);
            await withSystem(this.db, 'reconcile: audit repair', (tx) =>
              appendAudit(tx, {
                orgId: org.id,
                actor: 'system',
                action: 'billing.mirror_repaired',
                target: org.id,
                payload: { redis: redisWallet.toString(), ledger: ledger.toString() },
              }),
            );
            this.log.error(
              { orgId: org.id, redis: redisWallet.toString(), ledger: ledger.toString() },
              'ALERT reconciliation repaired the balance mirror',
            );
            await this.alerts.send(
              'reconciliation_repaired',
              `Org ${org.id}: mirror ${redisWallet} set to ledger ${ledger}`,
              { orgId: org.id },
            );
          }
        } else {
          await this.redis.set(suspect, signature, 'EX', 600);
          this.log.error(
            { orgId: org.id, redis: redisWallet.toString(), ledger: ledger.toString() },
            'ALERT reconciliation mismatch',
          );
          await this.alerts.send(
            'reconciliation_mismatch',
            `Org ${org.id}: redis ${redisWallet} ≠ ledger ${ledger}`,
            { orgId: org.id },
          );
        }
      }
      const low = org.policy?.lowBalanceAlertMicros;
      if (org.billingMode === 'prepaid' && low !== null && low !== undefined && ledger < low) {
        const key = `omcp:alert:lowbal:${org.id}:${new Date().toISOString().slice(0, 10)}`;
        if (await this.redis.set(key, '1', 'EX', 86_400, 'NX')) {
          await this.alerts.send(
            'low_balance',
            `Org ${org.id} balance ${Money.toUsdString(ledger)} below ${Money.toUsdString(low)}`,
            { orgId: org.id },
          );
        }
      }
    }
    return { checked, mismatches, repaired };
  }
}

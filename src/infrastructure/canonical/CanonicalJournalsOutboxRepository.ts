import crypto from 'crypto';
import { CanonicalPool, CanonicalQueryClient } from './CanonicalCatalogStockRepository';

const SCHEMA_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED_SCHEMAS = new Set(['public', 'pg_catalog', 'information_schema']);

export class JournalBalanceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JournalBalanceError';
  }
}

export class JournalNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JournalNotFoundError';
  }
}

export interface CanonicalJournalLineInput {
  id?: string;
  accountCode: string;
  accountName: string;
  accountCategory: string;
  side: 'DEBIT' | 'CREDIT' | string;
  amountCents: number;
  memo?: string | null;
}

export interface CanonicalJournalRecord {
  tenantId: string;
  id: string;
  number: number;
  entryDate: string;
  description: string;
  accountingMethod: string;
  currency: string;
  status: string;
  kind: string;
  actorId: string;
  sourceId: string | null;
  reversalOf: string | null;
  referenceId: string | null;
  lines: Array<{
    id: string;
    accountCode: string;
    accountName: string;
    accountCategory: string;
    side: string;
    amountCents: number;
    memo: string | null;
  }>;
}

export interface CanonicalOutboxEventRecord {
  tenantId: string;
  id: string;
  streamId: string;
  sequence: number;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: Record<string, any>;
  status: string;
  attempts: number;
  cycleAttempts: number;
  version: number;
  leaseToken: string | null;
}

export class CanonicalJournalsOutboxRepository {
  public readonly schema: string;

  constructor(private readonly pool: CanonicalPool, schema: string = 'inventory') {
    if (!SCHEMA_RE.test(schema) || RESERVED_SCHEMAS.has(schema)) {
      throw new Error(`Invalid canonical schema name: ${schema}`);
    }
    this.schema = schema;
  }

  private tbl(name: string): string {
    return `"${this.schema}"."${name}"`;
  }

  private async withTenantTx<T>(
    tenantId: string,
    fn: (client: CanonicalQueryClient) => Promise<T>
  ): Promise<T> {
    if (!tenantId || !tenantId.trim()) {
      throw new Error('tenantId is required for canonical RLS context');
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('inventory.tenant_id', $1, true)", [tenantId]);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback error
      }
      throw err;
    } finally {
      client.release();
    }
  }

  private validateLines(lines: CanonicalJournalLineInput[]): void {
    if (!Array.isArray(lines) || lines.length < 2 || lines.length > 100) {
      throw new JournalBalanceError('Posted journal must have between 2 and 100 lines');
    }
    let debits = 0;
    let credits = 0;
    for (const ln of lines) {
      const amt = Math.trunc(Number(ln.amountCents));
      if (!Number.isFinite(amt) || amt < 1) {
        throw new JournalBalanceError('Line amountCents must be >= 1');
      }
      const side = String(ln.side).toUpperCase();
      if (side === 'DEBIT') debits += amt;
      else if (side === 'CREDIT') credits += amt;
      else throw new JournalBalanceError(`Invalid journal line side: ${side}`);
    }
    if (debits === 0 || debits !== credits) {
      throw new JournalBalanceError(`Unbalanced journal: debits=${debits}, credits=${credits}`);
    }
  }

  async postJournal(params: {
    tenantId: string;
    journalId: string;
    entryDate: string;
    description: string;
    accountingMethod: string;
    currency: string;
    actorId: string;
    kind: string;
    lines: CanonicalJournalLineInput[];
    sourceId?: string | null;
    referenceId?: string | null;
    reversalOf?: string | null;
  }): Promise<CanonicalJournalRecord> {
    this.validateLines(params.lines);

    return this.withTenantTx(params.tenantId, async (client) => {
      if (params.sourceId) {
        const existing = await client.query(
          `SELECT id FROM ${this.tbl('journals')} WHERE tenant_id = $1 AND source_id = $2`,
          [params.tenantId, params.sourceId]
        );
        if (existing.rows.length > 0) {
          return this.loadJournalInTx(client, params.tenantId, existing.rows[0].id);
        }
      }

      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `${this.schema}:${params.tenantId}:journals`,
      ]);
      const numRes = await client.query(
        `SELECT COALESCE(MAX(number), 0) + 1 AS next_num FROM ${this.tbl('journals')} WHERE tenant_id = $1`,
        [params.tenantId]
      );
      const nextNum = Number(numRes.rows[0]?.next_num || 1);

      await client.query(
        `INSERT INTO ${this.tbl('journals')}
         (tenant_id, id, number, entry_date, description, accounting_method, currency,
          status, source_id, reversal_of, reference_id, actor_id, kind)
         VALUES ($1, $2, $3, $4::date, $5, $6, $7, 'DRAFT', $8, $9, $10, $11, $12)`,
        [
          params.tenantId,
          params.journalId,
          nextNum,
          params.entryDate,
          params.description,
          params.accountingMethod.toUpperCase(),
          params.currency.toUpperCase(),
          params.sourceId ?? null,
          params.reversalOf ?? null,
          params.referenceId ?? null,
          params.actorId,
          params.kind.toUpperCase(),
        ]
      );

      for (const ln of params.lines) {
        await client.query(
          `INSERT INTO ${this.tbl('journal_lines')}
           (tenant_id, id, journal_id, account_code, account_name, account_category, side, amount_cents, memo)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            params.tenantId,
            ln.id || crypto.randomUUID(),
            params.journalId,
            ln.accountCode,
            ln.accountName,
            ln.accountCategory,
            String(ln.side).toUpperCase(),
            Math.trunc(ln.amountCents),
            ln.memo ?? null,
          ]
        );
      }

      await client.query(
        `UPDATE ${this.tbl('journals')} SET status = 'POSTED' WHERE tenant_id = $1 AND id = $2`,
        [params.tenantId, params.journalId]
      );

      return this.loadJournalInTx(client, params.tenantId, params.journalId);
    });
  }

  async reverseJournal(params: {
    tenantId: string;
    originalJournalId: string;
    reversalId: string;
    entryDate: string;
    actorId: string;
    description?: string;
  }): Promise<CanonicalJournalRecord> {
    const original = await this.getJournal(params.tenantId, params.originalJournalId);
    if (!original) {
      throw new JournalNotFoundError(`Journal ${params.originalJournalId} not found for tenant ${params.tenantId}`);
    }
    const flipped: CanonicalJournalLineInput[] = original.lines.map((ln) => ({
      accountCode: ln.accountCode,
      accountName: ln.accountName,
      accountCategory: ln.accountCategory,
      side: ln.side === 'DEBIT' ? 'CREDIT' : 'DEBIT',
      amountCents: ln.amountCents,
      memo: ln.memo,
    }));

    return this.postJournal({
      tenantId: params.tenantId,
      journalId: params.reversalId,
      entryDate: params.entryDate,
      description: params.description || `Reversal of journal #${original.number}`,
      accountingMethod: original.accountingMethod,
      currency: original.currency,
      actorId: params.actorId,
      kind: 'REVERSAL',
      lines: flipped,
      reversalOf: original.id,
      referenceId: original.referenceId,
    });
  }

  async getJournal(tenantId: string, journalId: string): Promise<CanonicalJournalRecord | null> {
    return this.withTenantTx(tenantId, async (client) => {
      const hdr = await client.query(
        `SELECT tenant_id, id, number, entry_date, description, accounting_method, currency,
                status, source_id, reversal_of, reference_id, actor_id, kind
         FROM ${this.tbl('journals')} WHERE tenant_id = $1 AND id = $2`,
        [tenantId, journalId]
      );
      if (!hdr.rows.length) return null;
      return this.loadJournalInTx(client, tenantId, journalId, hdr.rows[0]);
    });
  }

  async appendOutboxEvent(params: {
    tenantId: string;
    streamId: string;
    aggregateType: string;
    aggregateId: string;
    eventType: string;
    payload: Record<string, any>;
    eventId?: string;
  }): Promise<CanonicalOutboxEventRecord> {
    if (!params.payload || typeof params.payload !== 'object' || Array.isArray(params.payload)) {
      throw new Error('Outbox event payload must be a JSON object');
    }
    const eventId = params.eventId || crypto.randomUUID();

    return this.withTenantTx(params.tenantId, async (client) => {
      await client.query(
        `INSERT INTO ${this.tbl('outbox_streams')} (tenant_id, id, next_sequence)
         VALUES ($1, $2, 1) ON CONFLICT (tenant_id, id) DO NOTHING`,
        [params.tenantId, params.streamId]
      );
      const seqRes = await client.query(
        `SELECT next_sequence FROM ${this.tbl('outbox_streams')}
         WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [params.tenantId, params.streamId]
      );
      const sequence = Number(seqRes.rows[0].next_sequence);
      await client.query(
        `UPDATE ${this.tbl('outbox_streams')} SET next_sequence = next_sequence + 1
         WHERE tenant_id = $1 AND id = $2`,
        [params.tenantId, params.streamId]
      );
      await client.query(
        `INSERT INTO ${this.tbl('outbox_events')}
         (tenant_id, id, stream_id, sequence, aggregate_type, aggregate_id, event_type, payload, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, 'PENDING')`,
        [
          params.tenantId,
          eventId,
          params.streamId,
          sequence,
          params.aggregateType,
          params.aggregateId,
          params.eventType,
          JSON.stringify(params.payload),
        ]
      );
      return {
        tenantId: params.tenantId,
        id: eventId,
        streamId: params.streamId,
        sequence,
        aggregateType: params.aggregateType,
        aggregateId: params.aggregateId,
        eventType: params.eventType,
        payload: params.payload,
        status: 'PENDING',
        attempts: 0,
        cycleAttempts: 0,
        version: 0,
        leaseToken: null,
      };
    });
  }

  async leaseNextOutboxEvent(
    tenantId: string,
    leaseToken: string,
    leaseSeconds: number = 30
  ): Promise<CanonicalOutboxEventRecord | null> {
    return this.withTenantTx(tenantId, async (client) => {
      const sel = await client.query(
        `SELECT id, version FROM ${this.tbl('outbox_events')}
         WHERE tenant_id = $1 AND status IN ('PENDING', 'RETRY')
           AND (next_attempt_at IS NULL OR next_attempt_at <= now())
         ORDER BY occurred_at ASC, sequence ASC
         FOR UPDATE SKIP LOCKED LIMIT 1`,
        [tenantId]
      );
      if (!sel.rows.length) return null;

      const upd = await client.query(
        `UPDATE ${this.tbl('outbox_events')}
         SET status = 'INFLIGHT', lease_token = $1,
             lease_expires_at = now() + ($2 * interval '1 second'),
             last_attempt_at = now(), attempts = attempts + 1,
             cycle_attempts = cycle_attempts + 1, version = version + 1
         WHERE tenant_id = $3 AND id = $4 AND version = $5
         RETURNING tenant_id, id, stream_id, sequence, aggregate_type, aggregate_id,
                   event_type, payload, status, attempts, cycle_attempts, version, lease_token`,
        [leaseToken, Math.trunc(leaseSeconds), tenantId, sel.rows[0].id, Number(sel.rows[0].version)]
      );
      const r = upd.rows[0];
      return {
        tenantId: r.tenant_id,
        id: r.id,
        streamId: r.stream_id,
        sequence: Number(r.sequence),
        aggregateType: r.aggregate_type,
        aggregateId: r.aggregate_id,
        eventType: r.event_type,
        payload: typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload,
        status: r.status,
        attempts: Number(r.attempts),
        cycleAttempts: Number(r.cycle_attempts),
        version: Number(r.version),
        leaseToken: r.lease_token ?? null,
      };
    });
  }

  async markOutboxPublished(
    tenantId: string,
    eventId: string,
    leaseToken: string
  ): Promise<boolean> {
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `UPDATE ${this.tbl('outbox_events')}
         SET status = 'PUBLISHED', lease_token = NULL, lease_expires_at = NULL,
             published_at = now(), version = version + 1
         WHERE tenant_id = $1 AND id = $2 AND status = 'INFLIGHT' AND lease_token = $3
         RETURNING id`,
        [tenantId, eventId, leaseToken]
      );
      return res.rows.length > 0;
    });
  }

  private async loadJournalInTx(
    client: CanonicalQueryClient,
    tenantId: string,
    journalId: string,
    header?: any
  ): Promise<CanonicalJournalRecord> {
    const hdr =
      header ||
      (
        await client.query(
          `SELECT tenant_id, id, number, entry_date, description, accounting_method, currency,
                  status, source_id, reversal_of, reference_id, actor_id, kind
           FROM ${this.tbl('journals')} WHERE tenant_id = $1 AND id = $2`,
          [tenantId, journalId]
        )
      ).rows[0];

    const linesRes = await client.query(
      `SELECT id, account_code, account_name, account_category, side, amount_cents, memo
       FROM ${this.tbl('journal_lines')}
       WHERE tenant_id = $1 AND journal_id = $2 ORDER BY id ASC`,
      [tenantId, journalId]
    );

    return {
      tenantId: hdr.tenant_id,
      id: hdr.id,
      number: Number(hdr.number),
      entryDate: hdr.entry_date instanceof Date ? hdr.entry_date.toISOString().slice(0, 10) : String(hdr.entry_date),
      description: hdr.description,
      accountingMethod: hdr.accounting_method,
      currency: hdr.currency,
      status: hdr.status,
      kind: hdr.kind,
      actorId: hdr.actor_id,
      sourceId: hdr.source_id ?? null,
      reversalOf: hdr.reversal_of ?? null,
      referenceId: hdr.reference_id ?? null,
      lines: linesRes.rows.map((l: any) => ({
        id: l.id,
        accountCode: l.account_code,
        accountName: l.account_name,
        accountCategory: l.account_category,
        side: l.side,
        amountCents: Number(l.amount_cents),
        memo: l.memo ?? null,
      })),
    };
  }
}

import {
  CanonicalJournalsOutboxRepository,
  JournalBalanceError,
  JournalNotFoundError,
} from '../CanonicalJournalsOutboxRepository';

function makeMockPool(results: Array<{ rows: any[] }>) {
  const queue = [...results];
  const client = {
    query: jest.fn(async (sql: string) => {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' || sql.startsWith("SELECT set_config")) {
        return { rows: [] };
      }
      return queue.shift() ?? { rows: [] };
    }),
    release: jest.fn(),
  };
  return { pool: { connect: jest.fn(async () => client) }, client };
}

describe('CanonicalJournalsOutboxRepository (Express)', () => {
  it('validates schema, tenantId, and journal line balance', async () => {
    const { pool } = makeMockPool([]);
    expect(new CanonicalJournalsOutboxRepository(pool, 'inventory').schema).toBe('inventory');
    expect(() => new CanonicalJournalsOutboxRepository(pool, 'public')).toThrow('Invalid canonical schema name');

    const repo = new CanonicalJournalsOutboxRepository(pool);
    await expect(
      repo.postJournal({
        tenantId: 't1', journalId: 'j1', entryDate: '2026-12-03', description: 'Bad',
        accountingMethod: 'ACCRUAL', currency: 'USD', actorId: 'a1', kind: 'MANUAL',
        lines: [{ accountCode: '1000', accountName: 'Cash', accountCategory: 'ASSET', side: 'DEBIT', amountCents: 100 }],
      })
    ).rejects.toThrow(JournalBalanceError);

    await expect(
      repo.postJournal({
        tenantId: 't1', journalId: 'j1', entryDate: '2026-12-03', description: 'Unbalanced',
        accountingMethod: 'ACCRUAL', currency: 'USD', actorId: 'a1', kind: 'MANUAL',
        lines: [
          { accountCode: '1000', accountName: 'Cash', accountCategory: 'ASSET', side: 'DEBIT', amountCents: 100 },
          { accountCode: '4000', accountName: 'Rev', accountCategory: 'REVENUE', side: 'CREDIT', amountCents: 50 },
        ],
      })
    ).rejects.toThrow(JournalBalanceError);
  });

  it('posts, replays idempotently, fetches, and reverses journals', async () => {
    const hdr = {
      tenant_id: 't1', id: 'j1', number: 1, entry_date: '2026-12-03', description: 'Sale',
      accounting_method: 'ACCRUAL', currency: 'USD', status: 'POSTED', source_id: 'src-1',
      reversal_of: null, reference_id: 'ref-1', actor_id: 'a1', kind: 'MANUAL',
    };
    const dbLines = [
      { id: 'l1', account_code: '1000', account_name: 'Cash', account_category: 'ASSET', side: 'DEBIT', amount_cents: 500, memo: null },
      { id: 'l2', account_code: '4000', account_name: 'Rev', account_category: 'REVENUE', side: 'CREDIT', amount_cents: 500, memo: null },
    ];
    const inputLines = [
      { accountCode: '1000', accountName: 'Cash', accountCategory: 'ASSET', side: 'DEBIT', amountCents: 500 },
      { accountCode: '4000', accountName: 'Rev', accountCategory: 'REVENUE', side: 'CREDIT', amountCents: 500 },
    ];

    const { pool } = makeMockPool([
      // postJournal
      { rows: [] }, { rows: [] }, { rows: [{ next_num: 1 }] }, { rows: [] }, { rows: [] }, { rows: [] }, { rows: [] }, { rows: [hdr] }, { rows: dbLines },
      // idempotent replay
      { rows: [{ id: 'j1' }] }, { rows: [hdr] }, { rows: dbLines },
      // reverse missing
      { rows: [] },
      // reverse ok: getJournal + postJournal
      { rows: [hdr] }, { rows: dbLines },
      { rows: [] }, { rows: [{ next_num: 2 }] }, { rows: [] }, { rows: [] }, { rows: [] }, { rows: [] },
      { rows: [{ ...hdr, id: 'rev-1', number: 2, kind: 'REVERSAL', reversal_of: 'j1', source_id: null }] }, { rows: dbLines },
    ]);
    const repo = new CanonicalJournalsOutboxRepository(pool);

    const posted = await repo.postJournal({
      tenantId: 't1', journalId: 'j1', entryDate: '2026-12-03', description: 'Sale',
      accountingMethod: 'ACCRUAL', currency: 'USD', actorId: 'a1', kind: 'MANUAL', lines: inputLines, sourceId: 'src-1',
    });
    expect(posted.status).toBe('POSTED');
    expect(posted.number).toBe(1);

    const replay = await repo.postJournal({
      tenantId: 't1', journalId: 'j1-dup', entryDate: '2026-12-03', description: 'Sale',
      accountingMethod: 'ACCRUAL', currency: 'USD', actorId: 'a1', kind: 'MANUAL', lines: inputLines, sourceId: 'src-1',
    });
    expect(replay.id).toBe('j1');

    await expect(
      repo.reverseJournal({ tenantId: 't1', originalJournalId: 'missing', reversalId: 'r0', entryDate: '2026-12-03', actorId: 'a1' })
    ).rejects.toThrow(JournalNotFoundError);

    const rev = await repo.reverseJournal({ tenantId: 't1', originalJournalId: 'j1', reversalId: 'rev-1', entryDate: '2026-12-03', actorId: 'a1' });
    expect(rev.reversalOf).toBe('j1');
  });

  it('appends, leases, and publishes outbox events with lease fencing', async () => {
    const leasedRow = {
      tenant_id: 't1', id: 'ev-1', stream_id: 'stock-1', sequence: 1,
      aggregate_type: 'Stock', aggregate_id: 'v1', event_type: 'StockReceived',
      payload: { qty: 10 }, status: 'INFLIGHT', attempts: 1, cycle_attempts: 1, version: 1, lease_token: 'tok-1',
    };
    const { pool } = makeMockPool([
      // append
      { rows: [] }, { rows: [{ next_sequence: 1 }] }, { rows: [] }, { rows: [] },
      // lease empty
      { rows: [] },
      // lease ok
      { rows: [{ id: 'ev-1', version: 0 }] }, { rows: [leasedRow] },
      // publish ok & stale
      { rows: [{ id: 'ev-1' }] },
      { rows: [] },
    ]);
    const repo = new CanonicalJournalsOutboxRepository(pool);

    await expect(
      repo.appendOutboxEvent({ tenantId: 't1', streamId: 's1', aggregateType: 'S', aggregateId: 'a', eventType: 'E', payload: [] as any })
    ).rejects.toThrow('JSON object');

    const ev = await repo.appendOutboxEvent({
      tenantId: 't1', streamId: 'stock-1', aggregateType: 'Stock', aggregateId: 'v1', eventType: 'StockReceived', payload: { qty: 10 }, eventId: 'ev-1',
    });
    expect(ev.sequence).toBe(1);
    expect(await repo.leaseNextOutboxEvent('t1', 'tok-0')).toBeNull();
    const leased = await repo.leaseNextOutboxEvent('t1', 'tok-1');
    expect(leased?.status).toBe('INFLIGHT');
    expect(await repo.markOutboxPublished('t1', 'ev-1', 'tok-1')).toBe(true);
    expect(await repo.markOutboxPublished('t1', 'ev-1', 'wrong')).toBe(false);
  });
});

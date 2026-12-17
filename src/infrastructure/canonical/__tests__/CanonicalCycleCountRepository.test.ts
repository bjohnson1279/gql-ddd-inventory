import {
  CanonicalCycleCountRepository,
  CycleCountNotFoundError,
  CycleCountStateError,
  CycleCountValidationError,
} from '../CanonicalCycleCountRepository';
import { CanonicalCycleCountHandler, cycleCountsUseCanonicalStorage } from '../CanonicalCycleCountHandler';
import { CanonicalPool, CanonicalQueryClient } from '../CanonicalCatalogStockRepository';

/**
 * SQL-shape checks only. Real isolation under forced RLS and a NOBYPASSRLS role is proven by
 * the parent repository's tests/harness/test_canonical_cycle_counts.py against PostgreSQL 16.
 */
function makeMockPool(responses: Array<{ rows?: any[] }>) {
  let idx = 0;
  const calls: Array<{ sql: string; params?: any[] }> = [];
  const client: CanonicalQueryClient = {
    query: jest.fn(async (sql: string, params?: any[]) => {
      calls.push({ sql, params });
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' || sql.includes('set_config')) {
        return { rows: [], rowCount: 0 };
      }
      const next = responses[idx++] || { rows: [] };
      return { rows: next.rows ?? [], rowCount: next.rows?.length ?? 0 };
    }),
    release: jest.fn(),
  };
  const pool: CanonicalPool = { connect: jest.fn(async () => client) };
  return { pool, client, calls };
}

const countRow = (status = 'PENDING', locationId: string | null = 'loc-main') => ({
  tenant_id: 't1',
  id: 'cc-1',
  name: 'Count',
  status,
  abc_class: 'A',
  zone: null,
  location_id: locationId,
  is_blind: false,
  created_by: null,
  created_at: new Date('2026-12-09T00:00:00Z'),
  completed_at: status === 'COMPLETED' ? new Date('2026-12-09T01:00:00Z') : null,
  version: status === 'COMPLETED' ? 1 : 0,
});

describe('CanonicalCycleCountRepository', () => {
  test('rejects reserved schemas and an empty tenant', async () => {
    const { pool } = makeMockPool([]);
    expect(() => new CanonicalCycleCountRepository(pool, 'public')).toThrow();
    const repo = new CanonicalCycleCountRepository(pool, 'inventory');
    await expect(repo.list('')).rejects.toThrow(/tenantId/);
  });

  test('start inserts a PENDING count for the given tenant and validates abcClass', async () => {
    const { pool, calls } = makeMockPool([{ rows: [countRow()] }]);
    const repo = new CanonicalCycleCountRepository(pool, 'inventory');
    const count = await repo.start({ tenantId: 't1', id: 'cc-1', name: ' Count ', locationId: 'loc-main' });
    expect(count).toMatchObject({ id: 'cc-1', tenantId: 't1', status: 'PENDING', locationId: 'loc-main' });
    const insert = calls.find((c) => c.sql.includes('INSERT INTO "inventory"."cycle_counts"'))!;
    expect(insert.params?.slice(0, 3)).toEqual(['t1', 'cc-1', 'Count']);
    expect(calls.find((c) => c.sql.includes('set_config'))!.params).toEqual(['t1']);
    await expect(repo.start({ tenantId: 't1', name: 'x', abcClass: 'Z' })).rejects.toBeInstanceOf(
      CycleCountValidationError
    );
  });

  test('submit reconciles stock, writes a movement and a line, then completes the count', async () => {
    const { pool, calls } = makeMockPool([
      { rows: [countRow()] },
      { rows: [{ id: 'var-1' }] },
      { rows: [{ quantity: '10.000000', allocated: '0.000000', version: 1 }] },
      { rows: [] }, // UPDATE stock
      { rows: [] }, // INSERT movement
      { rows: [] }, // INSERT line
      { rows: [countRow('COMPLETED')] },
    ]);
    const repo = new CanonicalCycleCountRepository(pool, 'inventory');
    const out = await repo.submit('t1', 'cc-1', [{ sku: 'SKU-1', countedQuantity: 8 }]);
    expect(out.count.status).toBe('COMPLETED');
    expect(out.lines).toEqual([
      expect.objectContaining({ variantId: 'var-1', locationId: 'loc-main', previousQuantity: '10.000000', countedQuantity: '8' }),
    ]);
    expect(out.lines[0].stockMovementId).toBeTruthy();
    const sqls = calls.map((c) => c.sql);
    expect(sqls[0]).toBe('BEGIN');
    expect(sqls[sqls.length - 1]).toBe('COMMIT');
    expect(sqls.some((s) => s.includes('FOR UPDATE') && s.includes('cycle_counts'))).toBe(true);
    expect(sqls.some((s) => s.includes('INSERT INTO "inventory"."stock_movements"'))).toBe(true);
  });

  test('submit writes no movement when the count matches stock', async () => {
    const { pool, calls } = makeMockPool([
      { rows: [countRow()] },
      { rows: [{ id: 'var-1' }] },
      { rows: [{ quantity: '8.000000', allocated: '0', version: 1 }] },
      { rows: [] },
      { rows: [] },
      { rows: [countRow('COMPLETED')] },
    ]);
    const repo = new CanonicalCycleCountRepository(pool, 'inventory');
    const out = await repo.submit('t1', 'cc-1', [{ sku: 'SKU-1', countedQuantity: '8' }]);
    expect(out.lines[0].stockMovementId).toBeNull();
    expect(calls.some((c) => c.sql.includes('stock_movements'))).toBe(false);
  });

  test('submit refuses a missing count, a completed count, an unknown SKU and stock below allocated', async () => {
    let repo = new CanonicalCycleCountRepository(makeMockPool([{ rows: [] }]).pool);
    await expect(repo.submit('t1', 'cc-x', [])).rejects.toBeInstanceOf(CycleCountNotFoundError);

    const completed = makeMockPool([{ rows: [countRow('COMPLETED')] }]);
    repo = new CanonicalCycleCountRepository(completed.pool);
    await expect(repo.submit('t1', 'cc-1', [])).rejects.toBeInstanceOf(CycleCountStateError);
    expect(completed.calls.map((c) => c.sql)).toContain('ROLLBACK');

    repo = new CanonicalCycleCountRepository(makeMockPool([{ rows: [countRow()] }, { rows: [] }]).pool);
    await expect(repo.submit('t1', 'cc-1', [{ sku: 'NOPE', countedQuantity: 1 }])).rejects.toBeInstanceOf(
      CycleCountNotFoundError
    );

    repo = new CanonicalCycleCountRepository(
      makeMockPool([
        { rows: [countRow()] },
        { rows: [{ id: 'var-1' }] },
        { rows: [{ quantity: '10', allocated: '5', version: 1 }] },
      ]).pool
    );
    await expect(repo.submit('t1', 'cc-1', [{ sku: 'SKU-1', countedQuantity: 4 }])).rejects.toBeInstanceOf(
      CycleCountStateError
    );
  });

  test('submit validates lines before opening a transaction', async () => {
    const { pool } = makeMockPool([]);
    const repo = new CanonicalCycleCountRepository(pool);
    await expect(repo.submit('t1', 'cc-1', [{ sku: 'SKU-1', countedQuantity: -1 }])).rejects.toBeInstanceOf(
      CycleCountValidationError
    );
    expect(pool.connect).not.toHaveBeenCalled();
  });
});

describe('CanonicalCycleCountHandler', () => {
  test('maps tenant mismatch, missing auth and repository errors to HTTP statuses', async () => {
    const { pool } = makeMockPool([{ rows: [] }]);
    const handler = new CanonicalCycleCountHandler(new CanonicalCycleCountRepository(pool));
    expect((await handler.start('t1', { tenantId: 't2', name: 'x' })).status).toBe(403);
    expect((await handler.submit('t1', { tenant_id: 't2', id: 'cc-1' })).status).toBe(403);
    expect((await handler.list(undefined)).status).toBe(401);
    expect((await handler.submit('t1', {})).status).toBe(400);
    expect((await handler.submit('t1', { id: 'cc-x', countedLines: [] })).status).toBe(404);
    expect(pool.connect).toHaveBeenCalledTimes(1);
  });
});

describe('cycleCountsUseCanonicalStorage', () => {
  test('requires an explicit STORAGE_MODE=canonical; a postgres DATABASE_URL alone keeps the legacy path', () => {
    expect(cycleCountsUseCanonicalStorage({ DATABASE_URL: 'postgresql://u:p@db:5432/inventory' })).toBe(false);
    expect(cycleCountsUseCanonicalStorage({ STORAGE_MODE: 'legacy', DATABASE_URL: 'postgresql://db/x' })).toBe(false);
    expect(cycleCountsUseCanonicalStorage({ STORAGE_MODE: ' Canonical ' })).toBe(true);
  });
});
